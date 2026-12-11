/**
 * A source link as the page shows it. The search can return a URL with junk on the end (one ended
 * in a run of empty `amp` parameters, from a page's AMP version), so those are dropped; the rest
 * of the link is left exactly as the model cited it. The text is the site and the page's own name,
 * short enough to read at phone width.
 */
export function sourceLink(url: string): { href: string; text: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { href: url, text: url };
  }
  // Only when there is one: rewriting the query re-encodes every other parameter in it.
  if (parsed.searchParams.has("amp")) parsed.searchParams.delete("amp");
  const page = parsed.pathname.split("/").filter(Boolean).at(-1);
  const site = parsed.hostname.replace(/^www\./, "");
  return { href: parsed.href, text: page ? `${site} · ${page}` : site };
}
