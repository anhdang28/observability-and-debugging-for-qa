#!/usr/bin/env node
/**
 * Repository Validator for observability-and-debugging-for-qa
 * Checks:
 *  1. JSON syntax validity
 *  2. YAML basic structure sanity
 *  3. SVG structural & security hygiene (starts with <svg, ends with </svg>, zero <script>)
 *  4. Relative Markdown links & images exist on disk
 *  5. Balanced Markdown fenced code blocks
 *  6. Mermaid hygiene (zero HTML tags; special chars in node labels double-quoted)
 *  7. GitHub Alerts hygiene (non-consecutive, non-nested)
 *  8. Sanitization (zero forbidden style phrases, zero local path or private/proprietary leaks)
 *
 * Runtime: Node.js 22+ built-in standard library (zero external dependencies)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'reports']);
const TEXT_EXTENSIONS = new Set(['.md', '.mjs', '.js', '.json', '.yml', '.yaml', '.txt', '.svg']);

const errors = [];
let checkedMarkdownFiles = 0;
let checkedJsonFiles = 0;
let checkedYamlFiles = 0;
let checkedSvgFiles = 0;
let checkedLinks = 0;
let checkedMermaidBlocks = 0;
let checkedTextFiles = 0;

function addError(relPath, message) {
  errors.push(`${relPath}: ${message}`);
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function buildSanitizationRules() {
  const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');

  const forbiddenStyleRegexes = [
    { label: 'forbidden style phrase (P-JS)', regex: new RegExp(`\\b${['P', 'ure'].join('')}\\s+JS\\b`, 'i') },
    {
      label: 'forbidden style phrase (P-JavaScript)',
      regex: new RegExp(`\\b${['P', 'ure'].join('')}\\s+JavaScript\\b`, 'i')
    },
    {
      label: 'forbidden style phrase (P-Node.js)',
      regex: new RegExp(`\\b${['P', 'ure'].join('')}\\s+Node\\.js\\b`, 'i')
    },
    {
      label: 'forbidden style phrase (VN-Node.js)',
      regex: new RegExp(`\\b${['thu', '\u1ea7n'].join('')}\\s+Node\\.js\\b`, 'iu')
    }
  ];

  const localPathRegexes = [
    { label: 'macOS local path leak', regex: new RegExp(`${['/', 'Users', '/'].join('')}[A-Za-z0-9._-]+`, 'i') },
    { label: 'Windows local path leak', regex: new RegExp(`${['C:', '\\\\', 'Users', '\\\\'].join('')}[A-Za-z0-9._-]+`, 'i') }
  ];

  const proprietaryTokens = [
    'cHZp',
    'YWltaWNh',
    'aW5maW5h',
    'bmV3LWtpcm8=',
    'aHV1dHJp',
    'bGFya3N1aXRl'
  ].map((b64) => ({
    label: 'proprietary/private identifier leak',
    regex: new RegExp(`\\b${decode(b64)}\\b`, 'i')
  }));

  const secretRegexes = [
    { label: 'GitHub PAT leak', regex: /\bghp_[A-Za-z0-9]{20,}\b/ },
    { label: 'AWS access key leak', regex: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: 'Private key block leak', regex: /-----BEGIN (?:RSA|EC|OPENSSH) PRIVATE KEY-----/ }
  ];

  return [...forbiddenStyleRegexes, ...localPathRegexes, ...proprietaryTokens, ...secretRegexes];
}

const SANITIZATION_RULES = buildSanitizationRules();

function validateSanitization(relPath, content) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SANITIZATION_RULES) {
      if (rule.regex.test(line)) {
        addError(relPath, `Line ${i + 1}: ${rule.label} detected.`);
      }
    }
  }
}

function validateYamlBasic(relPath, content) {
  checkedYamlFiles++;
  const lines = content.split(/\r?\n/);
  if (!content.trim()) {
    addError(relPath, 'YAML file is empty.');
    return;
  }
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('\t')) {
      addError(relPath, `Line ${i + 1}: Tab indentation found in YAML (use spaces).`);
    }
  }
}

function validateSvgBasic(relPath, content) {
  checkedSvgFiles++;
  const trimmed = content.trim();
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) {
    addError(relPath, 'SVG file must start with <svg and end with </svg>.');
  }
  if (/<script\b/i.test(trimmed)) {
    addError(relPath, 'Embedded <script> tag detected inside SVG (strictly forbidden).');
  }
}

function validateMermaidBlock(relPath, blockLines, startLine) {
  checkedMermaidBlocks++;
  const htmlTagRegex = /<\/?(?:br|b|i|u|strong|em|span|div|p|a|font|sub|sup|code)\b[^>]*>/i;
  const directiveRegex =
    /^\s*(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|xychart-beta|subgraph|end|direction|classDef|class|style|linkStyle|click|participant|actor|note|loop|alt|else|opt|par|and|rect|activate|deactivate|%%)\b/;

  for (let idx = 0; idx < blockLines.length; idx++) {
    const line = blockLines[idx];
    const lineNo = startLine + idx;

    if (htmlTagRegex.test(line)) {
      addError(relPath, `Line ${lineNo}: HTML tag detected inside Mermaid diagram (strictly forbidden).`);
    }

    if (directiveRegex.test(line)) continue;

    const nodeRe = /\b([A-Za-z0-9_-]+)\[/g;
    let match;
    while ((match = nodeRe.exec(line)) !== null) {
      const openIdx = match.index + match[0].length - 1;
      const afterOpen = line.slice(openIdx + 1);

      if (afterOpen.startsWith('"')) continue;

      let inner = '';
      if (afterOpen.startsWith('(') || afterOpen.startsWith('[') || afterOpen.startsWith('/') || afterOpen.startsWith('\\')) {
        const innerAfterShape = afterOpen.slice(1);
        if (innerAfterShape.startsWith('"')) continue;
        const closePos = afterOpen.indexOf(']');
        if (closePos === -1) continue;
        inner = afterOpen.slice(1, Math.max(1, closePos - 1));
      } else {
        const closePos = afterOpen.indexOf(']');
        if (closePos === -1) continue;
        inner = afterOpen.slice(0, closePos);
      }

      if (/[():\/]/.test(inner)) {
        addError(
          relPath,
          `Line ${lineNo}: Unquoted Mermaid node label "${inner}" contains special characters; wrap in double quotes like ${match[1]}["..."].`
        );
      }
    }
  }
}

function stripInlineCode(line) {
  return line.replace(/`[^`]*`/g, '');
}

function validateMarkdown(relPath, fullPath, content) {
  checkedMarkdownFiles++;
  const lines = content.split(/\r?\n/);

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceLang = '';
  let mermaidLines = [];
  let mermaidStartLine = 0;

  let inAlertBlock = false;
  let justClosedAlertBlock = false;

  const alertStartRegex = /^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
  const nestedAlertRegex = /^>\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      fenceLang = fenceMatch[2].trim().toLowerCase().split(/\s+/)[0] || '';
      if (fenceLang === 'mermaid') {
        mermaidLines = [];
        mermaidStartLine = lineNo + 1;
      }
      inAlertBlock = false;
      justClosedAlertBlock = false;
      continue;
    }

    if (inFence) {
      const closeRegex = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRegex.test(line)) {
        if (fenceLang === 'mermaid') {
          validateMermaidBlock(relPath, mermaidLines, mermaidStartLine);
        }
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        fenceLang = '';
        mermaidLines = [];
      } else if (fenceLang === 'mermaid') {
        mermaidLines.push(line);
      }
      continue;
    }

    if (nestedAlertRegex.test(line)) {
      addError(relPath, `Line ${lineNo}: Nested GitHub Alert detected.`);
    }

    if (alertStartRegex.test(line)) {
      if (inAlertBlock || justClosedAlertBlock) {
        addError(relPath, `Line ${lineNo}: Consecutive GitHub Alerts detected (separate alerts with regular content).`);
      }
      inAlertBlock = true;
      justClosedAlertBlock = false;
    } else if (/^>/.test(line)) {
      // Continuation
    } else if (line.trim() === '') {
      if (inAlertBlock) {
        inAlertBlock = false;
        justClosedAlertBlock = true;
      }
    } else {
      inAlertBlock = false;
      justClosedAlertBlock = false;
    }

    const cleanedLine = stripInlineCode(line);
    const linkRegex = /!?\[[^\]]*\]\(([^)]+)\)/g;
    let linkMatch;
    while ((linkMatch = linkRegex.exec(cleanedLine)) !== null) {
      const rawTarget = linkMatch[1].trim();
      if (!rawTarget) continue;

      let target =
        rawTarget.startsWith('<') && rawTarget.includes('>')
          ? rawTarget.slice(1, rawTarget.indexOf('>'))
          : rawTarget.split(/\s+/)[0];

      if (
        target.startsWith('#') ||
        target.startsWith('http://') ||
        target.startsWith('https://') ||
        target.startsWith('mailto:') ||
        target.startsWith('tel:') ||
        target.startsWith('data:')
      ) {
        continue;
      }

      const pathOnly = target.split('#')[0].split('?')[0];
      if (!pathOnly) continue;

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathOnly);
      } catch {
        decodedPath = pathOnly;
      }

      const resolved = decodedPath.startsWith('/')
        ? path.join(repoRoot, decodedPath)
        : path.resolve(path.dirname(fullPath), decodedPath);

      checkedLinks++;
      if (!fs.existsSync(resolved)) {
        addError(relPath, `Line ${lineNo}: Broken relative link '${target}' (resolved: ${path.relative(repoRoot, resolved)}).`);
      }
    }
  }

  if (inFence) {
    addError(relPath, `Unclosed fenced code block (${fenceChar.repeat(fenceLen)}${fenceLang}) reached end of file.`);
  }
}

function main() {
  const allFiles = walkFiles(repoRoot);

  for (const fullPath of allFiles) {
    const relPath = path.relative(repoRoot, fullPath);
    const ext = path.extname(fullPath).toLowerCase();

    if (ext === '.json') {
      checkedJsonFiles++;
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        JSON.parse(raw);
      } catch (err) {
        addError(relPath, `Invalid JSON: ${err.message}`);
      }
    }

    if (ext === '.yml' || ext === '.yaml') {
      const content = fs.readFileSync(fullPath, 'utf8');
      validateYamlBasic(relPath, content);
    }

    if (ext === '.svg') {
      const content = fs.readFileSync(fullPath, 'utf8');
      validateSvgBasic(relPath, content);
    }

    if (TEXT_EXTENSIONS.has(ext)) {
      checkedTextFiles++;
      const content = fs.readFileSync(fullPath, 'utf8');
      validateSanitization(relPath, content);

      if (ext === '.md') {
        validateMarkdown(relPath, fullPath, content);
      }
    }
  }

  console.log('=== Observability & Debugging Repo Verification Summary ===');
  console.log(`Text files scanned:   ${checkedTextFiles}`);
  console.log(`JSON files parsed:    ${checkedJsonFiles}`);
  console.log(`YAML files checked:   ${checkedYamlFiles}`);
  console.log(`SVG maps checked:     ${checkedSvgFiles}`);
  console.log(`Markdown files:       ${checkedMarkdownFiles}`);
  console.log(`Mermaid blocks:       ${checkedMermaidBlocks}`);
  console.log(`Relative links:       ${checkedLinks}`);
  console.log(`Errors found:         ${errors.length}`);

  if (errors.length > 0) {
    console.error('\nVerification FAILED:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log('\nVerification PASSED: All repository quality, SVG, YAML/JSON, Mermaid, and sanitization checks succeeded.');
}

main();
