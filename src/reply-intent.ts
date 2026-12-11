// Count only a reply that actually expresses interest in the offered application.
// Ambiguous messages remain available for review, but do not inflate the sales total.
export function commercialInterest(text: string): 'positive' | 'negative' | 'unknown' {
  const value = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (/\b(?:no me interesa|no estamos interesados|sin interes|not interested|no interest|pas interesse|ne m.interesse pas|sem interesse|nao tenho interesse|no quiero (?:probar|comprar|contratar)|do not contact|unsubscribe|stop)\b/.test(value)) return 'negative';
  if (/\b(?:quiero (?:probar|contratar|suscribirme|comprar|una demo|una demostracion)|me interesa|estoy interesado|estamos interesados|quisiera (?:probar|conocer|contratar)|podemos (?:probar|agendar)|cuanto cuesta|cual es el precio|enviame (?:informacion|el enlace)|i(?: am|'m) interested|we are interested|i(?: would|'d) like to (?:try|buy|subscribe|see a demo)|how much (?:does it cost|is it)|je suis interesse|nous sommes interesses|combien (?:ca coute|coute)|tenho interesse|quero (?:testar|contratar)|quanto custa)\b/.test(value)) return 'positive';
  return 'unknown';
}
