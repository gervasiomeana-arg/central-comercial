export function socialBusinessProfile(url: URL) {
  const host = url.hostname.replace(/^(?:www\.|m\.)/, '');
  if (!['facebook.com', 'instagram.com'].includes(host)) return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  if (!parts.length || parts.length > 2 || (parts.length === 2 && !['about', 'contact'].includes(parts[1]))) return undefined;
  const account = parts[0].toLowerCase();
  if (!/^[a-z0-9._-]{2,}$/.test(account) ||
      /^(?:login|accounts|reel|reels|posts|people|watch|groups|p|search|share|help|pages|marketplace|explore|stories|profile\.php|privacy|terms)$/.test(account)) return undefined;
  return `${host}/${account}`;
}

export function organizationSourceKey(url: URL) {
  const host = url.hostname.replace(/^(?:www\.|m\.)/, '');
  return ['facebook.com', 'instagram.com'].includes(host) ? socialBusinessProfile(url) : url.hostname.replace(/^www\./, '');
}

export function organizationSourceHome(url: URL) {
  const profile = socialBusinessProfile(url);
  return profile ? new URL(`https://www.${profile}/`).href : new URL('/', url).href;
}
