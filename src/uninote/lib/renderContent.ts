import { marked } from 'marked';
import { extractYouTubeId } from './youtube';
import { resolveLocalImage } from '../utils/mediaStore';
import { sanitizeNoteHtml } from './sanitizeNoteHtml';
import { resolveLocalVisual, getLocalVisualMeta } from './visualsStore';
import { isVisualId } from './visualMarker';

export const getMediaLayoutStyles = (align: 'left' | 'center' | 'right', size: 'small' | 'medium' | 'large' | 'full', isVideo: boolean = false) => {
  const widthPercent = size === 'small' ? '35%' : size === 'medium' ? '65%' : size === 'large' ? '85%' : '100%';
  const minWidth = size === 'small'
    ? (isVideo ? 'min(280px, 100%)' : 'min(200px, 100%)')
    : size === 'medium'
      ? (isVideo ? 'min(360px, 100%)' : 'min(300px, 100%)')
      : size === 'large' ? (isVideo ? 'min(480px, 100%)' : 'min(400px, 100%)') : '100%';

  let marginLeft = '0';
  let marginRight = 'auto';
  if (align === 'center') {
    marginLeft = 'auto';
    marginRight = 'auto';
  } else if (align === 'right') {
    marginLeft = 'auto';
    marginRight = '0';
  }

  return { widthPercent, minWidth, marginLeft, marginRight };
};

const MEDIA_GEAR_ICON_HTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 pointer-events-none transition-transform duration-300 group-hover/gear:rotate-45"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`;

const escapeAttribute = (value: string) => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

// High-Performance Rendering Helper
export const renderContent = (text: string) => {
  if (!text) return '';

  try {
    let processedText = text;
    const mathBlocks: string[] = [];
    const youtubeBlocks: string[] = [];
    const imageBlocks: string[] = [];
    const visualBlocks: string[] = [];

    // Placeholders must not be predictable substrings of the note itself. A
    // literal MATHTOKENX0X in user prose must never be replaced by a math block.
    let tokenSalt = 0;
    while (text.includes(`PKNOTETOKEN${tokenSalt}X`)) tokenSalt++;
    const tokenPrefix = `PKNOTETOKEN${tokenSalt}X`;
    const token = (kind: 'MATH' | 'YOUTUBE' | 'IMAGE' | 'VISUAL' | 'FENCE', index: number | string) => `${tokenPrefix}${kind}${index}X`;
    const getPlaceholder = () => token('MATH', mathBlocks.length);
    const getYouTubePlaceholder = () => token('YOUTUBE', youtubeBlocks.length);
    const getImagePlaceholder = () => token('IMAGE', imageBlocks.length);
    // Restore all extracted blocks in one pass. Replacing each placeholder with
    // a separate full-string scan is quadratic for notes with many visuals.
    const replaceTokens = (input: string, values: ReadonlyMap<string, string>) =>
      input.replace(new RegExp(`${tokenPrefix}(?:MATH|YOUTUBE|IMAGE|VISUAL|FENCE)\\d+X`, 'g'), match => values.get(match) ?? match);


    // Fence-aware note: [pk-visual] markers shown inside ``` code fences are
    // examples of the syntax, not live embeds — park fenced blocks aside
    // during visual extraction and restore them right after.
    const fenceBlocks: string[] = [];
    processedText = processedText.replace(/(`{3,})[\s\S]*?\1/g, (match) => {
      fenceBlocks.push(match);
      return `\n\n${token('FENCE', fenceBlocks.length - 1)}\n\n`;
    });

    // Park display math BEFORE media extraction so markers used as literal
    // examples inside $$...$$ / \[...\] / \begin{...} stay math, not embeds
    // (keeps preview aligned with the math-aware structured editor parser).
    for (const mathRe of [/\$\$([\s\S]+?)\$\$/g, /\\begin\{([\s\S]+?)\}([\s\S]+?)\\end\{\1\}/g, /\\\[([\s\S]+?)\\\]/g]) {
      processedText = processedText.replace(mathRe, match => {
        const id = getPlaceholder();
        mathBlocks.push(match);
        return id;
      });
    }

    // Step 0: Extract VS visual markers ([pk-visual](visual_…) @@align-size@@).
    // Simulations render in a sandboxed iframe (sanitizer hook enforces
    // sandbox="allow-scripts" only); diagrams/graphs as inert <img> blobs.
    // Until the visuals vault hydrates, a labelled placeholder keeps layout stable.
    processedText = processedText.replace(/\[pk-visual\]\(((?:[^()]+|\([^()]*\))+)\)(?:[ \t]*@@(left|center|right)[:-](small|medium|large|full)@@)?/gi, (match, url, alignMatch, sizeMatch) => {
      let cleanUrl = url.trim();
      let align: 'left' | 'center' | 'right' = (alignMatch as any) || 'center';
      let size: 'small' | 'medium' | 'large' | 'full' = (sizeMatch as any) || 'large';
      const insideMarker = cleanUrl.match(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/i);
      if (insideMarker) {
        if (!alignMatch) align = insideMarker[1].toLowerCase() as any;
        if (!sizeMatch) size = insideMarker[2].toLowerCase() as any;
        cleanUrl = cleanUrl.replace(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/gi, '').trim();
      }
      const id = cleanUrl.toLowerCase();
      if (!isVisualId(id)) return match;
      const meta = getLocalVisualMeta(id);
      const displayUrl = resolveLocalVisual(id);
      const { widthPercent, minWidth, marginLeft, marginRight } = getMediaLayoutStyles(align, size, false);
      // MIME is authoritative: a legacy record mislabeled 'diagram' that holds
      // text/html is still an interactive simulation and gets the simulation
      // thumbnail card + white-sliver badge.
      const isSimulation = meta?.mime === 'text/html' || meta?.kind === 'simulation';
      const kind = isSimulation ? 'simulation' : (meta?.kind || 'diagram');
      const title = meta?.title || 'Visual';
      const loadingHtml = `<div class="w-full rounded-2xl bg-black/50 flex flex-col items-center justify-center gap-2 text-text/60 text-sm" style="aspect-ratio: 16/10; min-height: 220px;"><span class="visual-simulation-sliver" aria-hidden="true"></span><span>Loading visual…</span></div>`;
      const inner = !meta || !displayUrl
        ? loadingHtml
        : isSimulation
          ? `<div class="visual-simulation-card rounded-2xl overflow-hidden bg-[#0c0c0e]"><div class="visual-simulation-bar flex items-center gap-2 pl-3 pr-11 py-2 bg-black/75"><span class="visual-simulation-sliver shrink-0" aria-hidden="true"></span><span class="text-[10px] font-bold uppercase tracking-widest text-white/90 shrink-0">Simulation</span><span class="text-xs text-white/60 truncate min-w-0 flex-1">${escapeAttribute(title)}</span><button type="button" class="visual-open-btn shrink-0 px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/25 border border-white/20 text-[10px] font-bold uppercase tracking-wide text-white cursor-pointer" data-visual-id="${id}" data-media-type="visual" title="Open full-screen simulation viewer" aria-label="Open full-screen simulation viewer">Open</button></div><div class="visual-simulation-stage relative w-full" style="aspect-ratio: 16/10; min-height: 220px;"><iframe data-visual-id="${id}" data-src="${escapeAttribute(displayUrl)}" title="${escapeAttribute(title)}" frameborder="0" class="w-full h-full absolute inset-0 rounded-b-2xl pointer-events-auto border-0 block" style="display:none"></iframe><button type="button" class="visual-run-btn absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/85 hover:bg-black/70 transition-colors cursor-pointer text-white" data-visual-id="${id}" title="Run this simulation right here" aria-label="Run this simulation right here"><span class="w-12 h-12 rounded-full bg-white/10 border border-white/25 flex items-center justify-center text-lg leading-none" aria-hidden="true">▶</span><span class="text-xs font-semibold tracking-wide">Run simulation</span><span class="text-[10px] text-white/45 px-6 text-center leading-snug">Starts only when you open it, so heavy projects never slow Pk-Note down</span></button></div></div>`
          : `<img src="${escapeAttribute(displayUrl)}" alt="${escapeAttribute(title)}" class="w-full h-auto rounded-2xl shadow-xl border border-white/10 block" loading="lazy" />`;
      const aspectStyle = isSimulation || !meta || !displayUrl ? 'aspect-ratio: 16/10; min-height: 220px;' : '';
      const embedHtml = `<div class="media-embed-wrapper visual-embed-wrapper${isSimulation ? ' visual-simulation-wrapper' : ''} block relative rounded-2xl my-4" data-visual-id="${id}" data-visual-title="${escapeAttribute(title)}" data-raw-url="${id}" data-media-type="visual" data-visual-kind="${kind}" data-align="${align}" data-size="${size}" style="width: ${widthPercent}; max-width: 100%; min-width: ${minWidth}; margin-left: ${marginLeft}; margin-right: ${marginRight}; ${aspectStyle}">${inner}<button type="button" class="media-adjust-trigger group/gear pointer-events-auto absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/80 hover:bg-accent hover:text-black text-white/90 border border-white/20 backdrop-blur-md flex items-center justify-center shadow-xl z-30 transition-all cursor-pointer hover:scale-110 active:scale-95" data-visual-id="${id}" data-raw-url="${id}" data-media-type="visual" data-align="${align}" data-size="${size}" title="Adjust Visual Size & Alignment" aria-label="Adjust Visual Size & Alignment">${MEDIA_GEAR_ICON_HTML}</button></div>`;
      const placeholder = token('VISUAL', visualBlocks.length);
      visualBlocks.push(embedHtml);
      return `\n\n${placeholder}\n\n`;
    });

    // Keep fenced blocks parked while every other extractor runs. Restoring
    // them too early would let YouTube/image/math extractors interpret literal
    // examples inside the code fence as live note content.

    // Step 0: Extract YouTube video markers
    // Format A: [youtube](URL) optional @@align-size@@
    processedText = processedText.replace(/\[(?:youtube|video|YouTube|VIDEO)\]\(((?:[^()]+|\([^()]*\))+)\)(?:[ \t]*@@(left|center|right)[:-](small|medium|large|full)@@)?/gi, (match, url, alignMatch, sizeMatch) => {
      let cleanUrl = url.trim();
      let align: 'left' | 'center' | 'right' = (alignMatch as any) || 'center';
      let size: 'small' | 'medium' | 'large' | 'full' = (sizeMatch as any) || 'large';
      const insideMarker = cleanUrl.match(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/i);
      if (insideMarker) {
        if (!alignMatch) align = insideMarker[1].toLowerCase() as any;
        if (!sizeMatch) size = insideMarker[2].toLowerCase() as any;
        cleanUrl = cleanUrl.replace(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/gi, '').trim();
      }
      const extracted = extractYouTubeId(cleanUrl);
      if (extracted) {
        const id = getYouTubePlaceholder();
        const { widthPercent, minWidth, marginLeft, marginRight } = getMediaLayoutStyles(align, size, true);
        const startParam = extracted.startTime ? `?start=${extracted.startTime}` : '';
        const embedHtml = `<div class="media-embed-wrapper youtube-embed-wrapper block relative rounded-2xl overflow-hidden border border-white/10 shadow-2xl bg-black my-4" data-video-id="${extracted.videoId}" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="video" data-align="${align}" data-size="${size}" style="width: ${widthPercent}; max-width: 100%; min-width: ${minWidth}; margin-left: ${marginLeft}; margin-right: ${marginRight}; aspect-ratio: 16/9;"><iframe src="https://www.youtube-nocookie.com/embed/${extracted.videoId}${startParam}" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen class="w-full h-full absolute inset-0 rounded-2xl pointer-events-auto" loading="lazy"></iframe><button type="button" class="media-adjust-trigger group/gear pointer-events-auto absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/80 hover:bg-accent hover:text-black text-white/90 border border-white/20 backdrop-blur-md flex items-center justify-center shadow-xl z-30 transition-all cursor-pointer hover:scale-110 active:scale-95" data-video-id="${extracted.videoId}" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="video" data-align="${align}" data-size="${size}" title="Adjust Video Size & Alignment" aria-label="Adjust Video Size & Alignment">${MEDIA_GEAR_ICON_HTML}</button></div>`;
        youtubeBlocks.push(embedHtml);
        return `\n\n${id}\n\n`;
      }
      return match;
    });

    // Format B: Standalone YouTube URL lines, optional @@align-size@@
    processedText = processedText.replace(/^([ \t]*)(https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]+|embed\/[^\s]+|shorts\/[^\s]+)|youtu\.be\/[a-zA-Z0-9_-]{11}[^\s]*))(?:[ \t]+@@(left|center|right)[:-](small|medium|large|full)@@)?([ \t]*)$/gim, (match, before, url, alignMatch, sizeMatch, after) => {
      let cleanUrl = url.trim();
      let align: 'left' | 'center' | 'right' = (alignMatch as any) || 'center';
      let size: 'small' | 'medium' | 'large' | 'full' = (sizeMatch as any) || 'large';
      const insideMarker = cleanUrl.match(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/i);
      if (insideMarker) {
        if (!alignMatch) align = insideMarker[1].toLowerCase() as any;
        if (!sizeMatch) size = insideMarker[2].toLowerCase() as any;
        cleanUrl = cleanUrl.replace(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/gi, '').trim();
      }
      const extracted = extractYouTubeId(cleanUrl);
      if (extracted) {
        const id = getYouTubePlaceholder();
        const { widthPercent, minWidth, marginLeft, marginRight } = getMediaLayoutStyles(align, size, true);
        const startParam = extracted.startTime ? `?start=${extracted.startTime}` : '';
        const embedHtml = `<div class="media-embed-wrapper youtube-embed-wrapper block relative rounded-2xl overflow-hidden border border-white/10 shadow-2xl bg-black my-4" data-video-id="${extracted.videoId}" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="video" data-align="${align}" data-size="${size}" style="width: ${widthPercent}; max-width: 100%; min-width: ${minWidth}; margin-left: ${marginLeft}; margin-right: ${marginRight}; aspect-ratio: 16/9;"><iframe src="https://www.youtube-nocookie.com/embed/${extracted.videoId}${startParam}" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen class="w-full h-full absolute inset-0 rounded-2xl pointer-events-auto" loading="lazy"></iframe><button type="button" class="media-adjust-trigger group/gear pointer-events-auto absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/80 hover:bg-accent hover:text-black text-white/90 border border-white/20 backdrop-blur-md flex items-center justify-center shadow-xl z-30 transition-all cursor-pointer hover:scale-110 active:scale-95" data-video-id="${extracted.videoId}" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="video" data-align="${align}" data-size="${size}" title="Adjust Video Size & Alignment" aria-label="Adjust Video Size & Alignment">${MEDIA_GEAR_ICON_HTML}</button></div>`;
        youtubeBlocks.push(embedHtml);
        return `\n\n${id}\n\n`;
      }
      return match;
    });

    // Step 0.5: Extract Markdown Images: ![alt](url) optional @@align-size@@
    processedText = processedText.replace(/!\[(.*?)\]\(((?:[^()]+|\([^()]*\))+)\)(?:[ \t]*@@(left|center|right)[:-](small|medium|large|full)@@)?/gi, (match, alt, url, alignMatch, sizeMatch) => {
      let cleanUrl = url.trim();
      let align: 'left' | 'center' | 'right' = (alignMatch as any) || 'center';
      let size: 'small' | 'medium' | 'large' | 'full' = (sizeMatch as any) || 'large';
      const insideMarker = cleanUrl.match(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/i);
      if (insideMarker) {
        if (!alignMatch) align = insideMarker[1].toLowerCase() as any;
        if (!sizeMatch) size = insideMarker[2].toLowerCase() as any;
        cleanUrl = cleanUrl.replace(/\s*@@(left|center|right)[:-](small|medium|large|full)@@/gi, '').trim();
      }
      const id = getImagePlaceholder();
      const { widthPercent, minWidth, marginLeft, marginRight } = getMediaLayoutStyles(align, size, false);
      const displayUrl = resolveLocalImage(cleanUrl);
      const imageHtml = `<div class="media-embed-wrapper image-embed-wrapper block relative rounded-2xl my-4 group/img" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="image" data-align="${align}" data-size="${size}" style="width: ${widthPercent}; max-width: 100%; min-width: ${minWidth}; margin-left: ${marginLeft}; margin-right: ${marginRight};"><img ${displayUrl ? `src="${escapeAttribute(displayUrl)}"` : ''} alt="${escapeAttribute(alt || '')}" class="w-full h-auto rounded-2xl shadow-xl border border-white/10 cursor-pointer block transition-all hover:opacity-95" loading="lazy" /><button type="button" class="media-adjust-trigger group/gear pointer-events-auto absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/80 hover:bg-accent hover:text-black text-white/90 border border-white/20 backdrop-blur-md flex items-center justify-center shadow-xl z-30 transition-all cursor-pointer hover:scale-110 active:scale-95" data-raw-url="${escapeAttribute(cleanUrl)}" data-media-type="image" data-align="${align}" data-size="${size}" title="Adjust Image Size & Alignment" aria-label="Adjust Image Size & Alignment">${MEDIA_GEAR_ICON_HTML}</button></div>`;
      imageBlocks.push(imageHtml);
      return `\n\n${id}\n\n`;
    });

    // Step 1: Extract Math Blocks ($$...$$, $...$, \begin{...}...\end{...}, etc.)
    processedText = processedText.replace(/\$\$([\s\S]+?)\$\$/g, (match) => {
      const id = getPlaceholder();
      mathBlocks.push(match);
      return id;
    });

    processedText = processedText.replace(/\\begin\{([\s\S]+?)\}([\s\S]+?)\\end\{\1\}/g, (match) => {
      const id = getPlaceholder();
      mathBlocks.push(match);
      return id;
    });

    processedText = processedText.replace(/\\\[([\s\S]+?)\\\]/g, (match) => {
      const id = getPlaceholder();
      mathBlocks.push(match);
      return id;
    });

    processedText = processedText.replace(/\\\(([\s\S]+?)\\\)/g, (match) => {
      const id = getPlaceholder();
      mathBlocks.push(match);
      return id;
    });

    processedText = processedText.replace(/\$([^\$\n]+?)\$/g, (match) => {
      const id = getPlaceholder();
      mathBlocks.push(match);
      return id;
    });

    // Restore fenced source only after all live-content extractors have run.
    // marked can then render the original code fence without reprocessing its
    // contents as embeds or math.
    processedText = replaceTokens(processedText, new Map(
      fenceBlocks.map((block, i) => [token('FENCE', i), block] as const),
    ));

    // Step 2: Run marked.parse() on the remaining text
    let html = marked.parse(processedText, { async: false }) as string;

    // Clean up <p> tags wrapping block media placeholders to maintain strict valid block hierarchy
    const blockTokenPattern = `${tokenPrefix}(?:YOUTUBE|IMAGE|VISUAL)\\d+X`;
    html = html.replace(new RegExp(`<p>\\s*(${blockTokenPattern})\\s*<\\/p>`, 'g'), '$1');

    // Strip stray alignment suffixes from prose only, preserving literal examples in math.
    html = html.replace(/\s*@@(?:left|center|right)[:-](?:small|medium|large|full)@@/gi, '');

    // Re-inject every extracted block in one pass, before sanitizing so the
    // DOMPurify hook can vet each iframe (sandbox="allow-scripts" only).
    const replacements = new Map<string, string>();
    mathBlocks.forEach((rawMath, i) => replacements.set(token('MATH', i), escapeAttribute(rawMath)));
    youtubeBlocks.forEach((embedHtml, i) => replacements.set(token('YOUTUBE', i), embedHtml));
    imageBlocks.forEach((imgHtml, i) => replacements.set(token('IMAGE', i), imgHtml));
    visualBlocks.forEach((embedHtml, i) => replacements.set(token('VISUAL', i), embedHtml));
    html = replaceTokens(html, replacements);

    // Step 4: Hide leaked image references if any
    html = html.replace(/!\[Pasted Image\]\[img_\d+\]/g, '<span class="hidden-image-ref">$&</span>');

    // Step 5: Responsive Horizontal Tables
    const withVisuals = html.replace(/<table/g, '<div class="table-wrapper"><table').replace(/<\/table>/g, '</table></div>');

    return sanitizeNoteHtml(withVisuals);
  } catch (e) {
    return sanitizeNoteHtml(text);
  }
};
