import { AppError } from '../../common/errors.js';

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function extractTemplateVariables(template) {
  const vars = new Set();
  if (!template) return [];
  for (const match of String(template).matchAll(PLACEHOLDER_REGEX)) {
    vars.add(match[1]);
  }
  return [...vars];
}

export function renderTemplate(template, data = {}, { allowedVariables = null, escape = true } = {}) {
  if (template === null || template === undefined) return null;

  const allowedSet = Array.isArray(allowedVariables) && allowedVariables.length > 0
    ? new Set(allowedVariables)
    : null;

  return String(template).replace(PLACEHOLDER_REGEX, (_full, key) => {
    if (allowedSet && !allowedSet.has(key)) {
      throw new AppError(400, `Template uses undeclared variable: ${key}`);
    }
    if (!Object.prototype.hasOwnProperty.call(data, key) || data[key] === undefined) {
      throw new AppError(400, `Missing template variable: ${key}`);
    }
    const raw = data[key] === null ? '' : String(data[key]);
    return escape ? escapeHtml(raw) : raw;
  });
}
