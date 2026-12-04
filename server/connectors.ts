import net from 'net';
import https from 'https';
import http from 'http';
import type { ConnectorInfo } from '../src/types.js';

export interface ConnectorTestResult {
  success: boolean;
  message: string;
  providerResponse?: any;
  errorDetails?: string;
}

export async function testConnectorReal(connector: ConnectorInfo): Promise<ConnectorTestResult> {
  switch (connector.type) {
    case 'email_smtp': {
      const host = connector.configSummary.host;
      const portText = String(connector.configSummary.port || '587').trim();
      const port = Number(portText);

      if (!host || host === 'No configurado' || host.includes('ejemplo') || host.includes('internal')) {
        return {
          success: false,
          message: 'Verificación fallida: Servidor SMTP no configurado.',
          errorDetails: 'Debe especificar un host SMTP real (ej. smtp.resend.com, smtp.sendgrid.net, etc.) y credenciales válidas.'
        };
      }

      if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
        return { success: false, message: 'Puerto SMTP inválido. Debe estar entre 1 y 65535.' };
      }

      return new Promise<ConnectorTestResult>(resolve => {
        const socket = new net.Socket();
        let banner = '';
        let complete = false;
        const finish = (result: ConnectorTestResult) => {
          if (complete) return;
          complete = true;
          clearTimeout(deadline);
          socket.destroy();
          resolve(result);
        };
        const deadline = setTimeout(() => finish({
          success: false,
          message: `Tiempo de espera agotado al conectar a ${host}:${port}. Verifique firewall y puerto.`,
          errorDetails: 'ETIMEDOUT: El servidor de correo no respondió en 5000ms.',
        }), 5000);

        socket.on('data', chunk => {
          banner += chunk.toString();
          const lineEnd = banner.indexOf('\n');
          if (lineEnd < 0 && banner.length <= 512) return;
          const line = banner.slice(0, lineEnd < 0 ? 512 : lineEnd).trim();
          if (/^220(?:[ -]|$)/.test(line) && lineEnd >= 0) {
            finish({
              success: true,
              message: `Conexión TCP y protocolo SMTP verificados exitosamente con ${host}:${port}.`,
              providerResponse: { banner: line.slice(0, 100) },
            });
          } else {
            finish({ success: false, message: 'El servidor no devolvió un saludo SMTP 220 válido.' });
          }
        });
        socket.once('close', () => finish({
          success: false,
          message: 'El servidor cerró la conexión antes de devolver el saludo SMTP.',
        }));
        socket.once('error', error => finish({
          success: false,
          message: `Fallo de conexión al servidor SMTP ${host}:${port}: ${error.message}`,
          errorDetails: `${(error as NodeJS.ErrnoException).code || 'ERR_SOCKET'}: ${error.message}`,
        }));
        socket.connect(port, host);
      });
    }

    case 'whatsapp_cloud': {
      const phoneNumberId = connector.configSummary.phoneNumberId;
      const token = process.env.WHATSAPP_ACCESS_TOKEN || connector.configSummary.token;

      if (!phoneNumberId || phoneNumberId === 'No configurado' || !token) {
        return {
          success: false,
          message: 'Verificación fallida: Falta Phone Number ID o Access Token de Meta Business.',
          errorDetails: 'Requiere System User Permanent Token y Phone Number ID verificados en developers.facebook.com.'
        };
      }

      try {
        const url = `https://graph.facebook.com/v19.0/${phoneNumberId}?fields=verified_name,code_verification_status,quality_rating`;
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });
        const data = await res.json();

        if (res.ok && data.id) {
          return {
            success: true,
            message: `Número de WhatsApp Business validado: ${data.verified_name || data.id} (Calidad: ${data.quality_rating || 'GREEN'}).`,
            providerResponse: data
          };
        } else {
          return {
            success: false,
            message: `Meta API rechazó la autenticación: ${data.error?.message || 'Error desconocido'}`,
            errorDetails: data.error ? JSON.stringify(data.error) : 'Respuesta HTTP no exitosa'
          };
        }
      } catch (err: any) {
        return {
          success: false,
          message: `Error de red al consultar Meta Graph API: ${err.message}`,
          errorDetails: String(err)
        };
      }
    }

    case 'telegram': {
      const token = process.env.TELEGRAM_BOT_TOKEN || connector.configSummary.botToken;

      if (!token || token === 'No configurado') {
        return {
          success: false,
          message: 'Verificación fallida: Token de Telegram Bot no configurado.',
          errorDetails: 'Debe obtener un bot token desde @BotFather.'
        };
      }

      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/getMe`);
        const data = await res.json();

        if (data.ok && data.result) {
          return {
            success: true,
            message: `Bot de Telegram autenticado: @${data.result.username} (${data.result.first_name}).`,
            providerResponse: data.result
          };
        } else {
          return {
            success: false,
            message: `Telegram API rechazó el token: ${data.description || 'Token inválido'}`,
            errorDetails: JSON.stringify(data)
          };
        }
      } catch (err: any) {
        return {
          success: false,
          message: `Error de red al consultar Telegram API: ${err.message}`,
          errorDetails: String(err)
        };
      }
    }

    case 'webhook': {
      const urlStr = connector.configSummary.webhookUrl;
      if (!urlStr || urlStr === 'No configurado' || (!urlStr.startsWith('http://') && !urlStr.startsWith('https://'))) {
        return {
          success: false,
          message: 'Verificación fallida: URL de webhook no válida o no pública.',
          errorDetails: 'Debe ser una URL HTTPS accesible públicamente.'
        };
      }

      try {
        const res = await fetch(urlStr, { method: 'OPTIONS' }).catch(() => fetch(urlStr, { method: 'GET' }));
        return {
          success: res.ok || res.status === 404 || res.status === 405,
          message: `Endpoint de webhook respondió con código HTTP ${res.status}.`,
          providerResponse: { status: res.status }
        };
      } catch (err: any) {
        return {
          success: false,
          message: `No se pudo conectar al endpoint de webhook: ${err.message}`,
          errorDetails: String(err)
        };
      }
    }

    default:
      return {
        success: false,
        message: 'Tipo de conector desconocido.'
      };
  }
}
