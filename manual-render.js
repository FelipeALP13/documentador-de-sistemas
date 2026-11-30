const fs = require('node:fs');
const path = require('node:path');

const KIND_LABELS = { geral: 'Tela', novo: 'Formulário de inclusão', aba: 'Aba', tela: 'Tela interna' };
const normalizeText = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const toPosix =value => String(value || '').split(/[\\/]+/).filter(Boolean).join('/');
const clean = (value, max = 120) => String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const uniqueList = (values, limit, max = 60) => [...new Set((values || []).map(value => clean(value, max)).filter(Boolean))].slice(0, limit);

// Lê o manifesto da varredura e associa cada imagem ao caminho de menu e ao
// tipo de tela. Não usa o texto completo da página: ele pode conter dados reais.
function loadRecords(run) {
    const file = path.join(run, 'scan-manifest.json');
    if (!fs.existsSync(file)) return new Map();
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return new Map(); }
    const records = new Map();
    for (const [order, record] of (Array.isArray(manifest.records) ? manifest.records : []).entries()) {
        const image = toPosix(record?.image);
        if (!image || records.has(image)) continue;
        records.set(image, {
            order,
            label: clean(record.label, 400),
            parts: String(record.label || '').split(' > ').map(part => clean(part)).filter(Boolean),
            kind: KIND_LABELS[record.kind] ? record.kind : 'geral',
            headings: uniqueList(record.heading, 6),
            tabs: uniqueList(record.tabs, 12),
            buttons: uniqueList(record.buttons, 20, 40),
        });
    }
    return records;
}

function fallbackParts(relative) {
    const folders = path.posix.dirname(relative).split('/').filter(part => part && part !== '.');
    const file = path.posix.basename(relative).replace(/\.[^.]+$/, '');
    return [...folders, file].map(part => part.replace(/_/g, ' '));
}

// Contexto curto e estruturado enviado junto com a imagem ao modelo.
function contextFor(info, records) {
    const record = records.get(info.relative);
    const parts = record?.parts?.length ? record.parts : fallbackParts(info.relative);
    return {
        label: parts.join(' > ').slice(0, 400),
        kind: record?.kind || 'geral',
        headings: record?.headings || [],
        tabs: record?.tabs || [],
        buttons: record?.buttons || [],
    };
}

// Ordena como a varredura percorreu o sistema (menu a menu), mantendo telas
// sem manifesto no fim, em ordem de pasta.
function orderImages(images, records) {
    return images.map((info, index) => ({ info, index, order: records.get(info.relative)?.order }))
        .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.index - b.index)
        .map(item => item.info);
}

const headingLevel = depth => '#'.repeat(Math.min(6, depth + 1));
const escapeMarkdown = text => String(text).replace(/([\\`*_[\]<#])/g, '\\$1');
const imageUrl = relative => relative.split('/').map(encodeURIComponent).join('/');

// O modelo escreve o conteúdo de uma tela; títulos do manual vêm do caminho
// do menu. Títulos gerados pelo modelo viram negrito para não quebrar o índice.
function demoteHeadings(text) {
    return String(text).replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm, (_match, title) => `\n**${title.replace(/\*\*/g, '')}**\n`)
        .replace(/^(\*\*[^*\n]+\*\*\s*:?)[ \t]*\n(?=\S)/gm, '$1\n\n').replace(/\n{3,}/g, '\n\n');
}

function renderManual(images, entries, model, { cached, records = new Map(), title = 'Manual do Sistema', generatedAt = new Date() } = {}) {
    const ordered = orderImages(images, records);
    const done = ordered.filter(info => cached(entries[info.relative], info, model));
    const lines = [`# ${title}`, '', `Gerado em ${generatedAt.toLocaleDateString('pt-BR')} · ${done.length}/${images.length} telas documentadas.`, ''];
    const toc = [], body = [], used = new Set();
    // Mesma sequência de âncoras que markdownToHtml gera para os títulos.
    slugify(title, used); slugify('Sumário', used);
    const tocLine = (depth, text) => toc.push(`${'  '.repeat(depth)}- [${escapeMarkdown(text)}](#${slugify(text, used)})`);
    let previous = [];
    for (const info of done) {
        const { label, kind, headings } = contextFor(info, records);
        const parts = label.split(' > ');
        // "Novo" sozinho é vago no sumário; acrescenta o título real do formulário.
        const ownTitle = headings[0] && ['novo', 'tela'].includes(kind) && normalizeText(headings[0]) !== normalizeText(parts.at(-1))
            ? `${parts.at(-1)} — ${headings[0]}` : parts.at(-1);
        // Abre os grupos de menu ainda não abertos (ex.: "Cadastros" antes de "Clientes").
        let common = 0;
        while (common < parts.length - 1 && common < previous.length && previous[common] === parts[common]) common++;
        for (let depth = common; depth < parts.length - 1; depth++) {
            body.push(`${headingLevel(depth + 1)} ${escapeMarkdown(parts[depth])}`, '');
            tocLine(depth, parts[depth]);
        }
        const depth = parts.length;
        body.push(`${headingLevel(depth)} ${escapeMarkdown(ownTitle)}`, '');
        tocLine(depth - 1, ownTitle);
        body.push(`*${KIND_LABELS[kind] || 'Tela'} · Caminho: ${escapeMarkdown(label)}*`, '');
        body.push(`![${escapeMarkdown(label)}](${imageUrl(info.relative)})`, '');
        body.push(demoteHeadings(entries[info.relative].text).trim(), '', '---', '');
        previous = parts;
    }
    if (toc.length) lines.push('## Sumário', '', ...toc, '', '---', '');
    return `${lines.join('\n')}${body.join('\n')}`;
}

// Conversor Markdown → HTML pequeno e seguro: todo texto é escapado antes da
// formatação, então conteúdo vindo das telas ou do modelo não vira HTML ativo.
const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function inline(text) {
    const stash = [];
    const keep = html => `\u0000${stash.push(html) - 1}\u0000`;
    let out = String(text).replace(/`([^`]+)`/g, (_m, code) => keep(`<code>${escapeHtml(code)}</code>`));
    out = out.replace(/\\([\\`*_[\]<>#])/g, (_m, char) => keep(escapeHtml(char)));
    out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, src) => /^(?:[a-z]+:|\/\/)/i.test(src) ? '' : keep(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`));
    out = out.replace(/\[([^\]]+)\]\((#[\w-]+)\)/g, (_m, label, href) => keep(`<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`));
    out = escapeHtml(out);
    out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/__(.+?)__/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>').replace(/(^|\W)_(?!\s)(.+?)_(?=\W|$)/g, '$1<em>$2</em>');
    // Trechos guardados podem conter outros (ex.: "\>" dentro do texto de uma imagem).
    const restore = value => value.replace(/\u0000(\d+)\u0000/g, (_m, index) => restore(stash[Number(index)]));
    return restore(out);
}
const slugify = (text, used) => {
    const base = String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'secao';
    let slug = base, n = 2;
    while (used.has(slug)) slug = `${base}-${n++}`;
    used.add(slug);
    return slug;
};

function markdownToHtml(markdown) {
    const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
    const html = [], used = new Set();
    let paragraph = [], lists = [];
    const flushParagraph = () => { if (paragraph.length) { html.push(`<p>${inline(paragraph.join(' '))}</p>`); paragraph = []; } };
    const closeLists = (indent = -1) => { while (lists.length && lists.at(-1).indent > indent) html.push(`</li></${lists.pop().tag}>`); };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) { flushParagraph(); continue; }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
        if (heading) {
            flushParagraph(); closeLists();
            const level = heading[1].length, text = heading[2].trim();
            const plain = text.replace(/\\([\\`*_[\]<>#])/g, '$1');
            html.push(`<h${level} id="${slugify(plain, used)}">${inline(text)}</h${level}>`);
        } else if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
            flushParagraph(); closeLists(); html.push('<hr>');
        } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] || '')) {
            flushParagraph(); closeLists();
            const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => inline(cell.trim()));
            html.push('<table><thead><tr>', ...cells(line).map(cell => `<th>${cell}</th>`), '</tr></thead><tbody>');
            i++;
            while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1])) html.push('<tr>', ...cells(lines[++i]).map(cell => `<td>${cell}</td>`), '</tr>');
            html.push('</tbody></table>');
        } else if (item) {
            flushParagraph();
            const indent = item[1].replace(/\t/g, '    ').length, tag = /\d/.test(item[2]) ? 'ol' : 'ul';
            closeLists(indent);
            if (lists.length && lists.at(-1).indent === indent && lists.at(-1).tag !== tag) closeLists(indent - 1);
            if (!lists.length || lists.at(-1).indent < indent) { html.push(`<${tag}><li>`); lists.push({ indent, tag }); }
            else html.push('</li><li>');
            html.push(inline(item[3]));
        } else if (/^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(line)) {
            flushParagraph(); closeLists(); html.push(`<p class="subtitulo">${inline(line.trim())}</p>`);
        } else if (lists.length && /^\s+\S/.test(line)) {
            html.push(` ${inline(line.trim())}`);
        } else {
            closeLists(); paragraph.push(line.trim());
        }
    }
    flushParagraph(); closeLists();
    return html.join('\n');
}

function renderHtml(markdown, title = 'Manual do Sistema') {
    return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:"Segoe UI",Roboto,Arial,sans-serif;color:#1f2933;line-height:1.55;max-width:960px;margin:0 auto;padding:32px 24px;background:#fff}
h1{font-size:2rem;border-bottom:3px solid #2563eb;padding-bottom:8px}h2{margin-top:2.5rem;color:#1e3a8a;border-bottom:1px solid #d9e2ec;padding-bottom:4px}
h3,h4,h5,h6{color:#243b53;margin-top:1.8rem}img{display:block;max-width:100%;border:1px solid #cbd2d9;border-radius:6px;margin:12px 0;box-shadow:0 1px 4px #0002}
table{border-collapse:collapse;width:100%;margin:12px 0}th,td{border:1px solid #d9e2ec;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f0f4f8}
code{background:#f0f4f8;padding:1px 4px;border-radius:3px}hr{border:0;border-top:1px solid #e4e7eb;margin:28px 0}em{color:#52606d}.subtitulo{margin:18px 0 4px;color:#1e3a8a}a{color:#1d4ed8}
@media print{body{max-width:none;padding:0}h2{break-before:page}img,table{break-inside:avoid}hr{display:none}}
</style></head><body>
${markdownToHtml(markdown)}
</body></html>
`;
}

module.exports = { loadRecords, contextFor, orderImages, renderManual, markdownToHtml, renderHtml, demoteHeadings, KIND_LABELS };
