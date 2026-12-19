// Keep the local path out of WebView. Only the basename and a digest are provided.
function parseFilename(name, key) {
  const raw = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  let title = raw
    .normalize('NFKC')
    .replace(/[_]+/g, ' ')
    .replace(/\.(?=[^\d]|[0-9]{1,3}(?:\D|$))/g, ' ')
    .replace(
      /(?:\s*(?:【[^】]+】|\[(?!\d{1,3}(?:v\d)?\])[^\]]+\]|\([^)]*(?:\d{3,4}p|x26[45]|BDRip)[^)]*\)))+$/i,
      '',
    )
    .replace(/\s+(?:480p|720p|1080[pi]|2160p|4K|BDRip|WEB-DL)\b.*$/i, '')
    .trim();
  const explicit =
    /(?:S(\d{1,2})\s*E(?:P)?|第\s*|(?:^|[\s.-])(?:EP?|#)\s*|\[)(\d{1,3})(?:v\d)?(?:\]|话|話|集|回|$|[\s.-])/i;
  const ep = title.match(explicit) || title.match(/()[-\s]+(\d{1,3})(?:v\d)?$/i);
  let episode = '',
    season = '';
  if (ep && ep.index > 0) {
    episode = String(Number(ep[2]));
    season = ep[1] ? String(Number(ep[1])) : '';
    title = title.slice(0, ep.index).replace(/[\s.-]+$/, '');
  }
  // For [group][title][09], keep the final bracketed title.
  title = title
    .replace(/^(?:\s*(?:【[^】]+】|\[[^\]]+\]))+\s*(?=[^\s【\[])/, '')
    .replace(/^.*(?:\[([^\]]+)\]|【([^】]+)】)$/, '$1$2')
    .trim();
  return { raw, title: title || raw, season, episode, key };
}
