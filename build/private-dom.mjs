import { parse } from 'acorn';
import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';

// This same small function also maps computed React class names, e.g. the grading state.
function token(name) {
  let hash = 2166136261;
  for (let i = 0; i < name.length; ++i) hash = Math.imul(hash ^ name.charCodeAt(i), 16777619);
  return 'm' + (hash >>> 0).toString(36);
}
const catalog = { classes: {}, ids: {}, attributes: {} };
function remember(group, name) {
  return catalog[group][name] ??= token(name);
}
export const id = name => remember('ids', name);
const cls = name => name.startsWith('ant-') ? name : remember('classes', name);
const dataNames = ['data-answer', 'data-invalid', 'data-question', 'data-score', 'data-help', 'data-guide-entry', 'data-hint-owner', 'data-hint-extra'];
function attribute(name) { return catalog.attributes[name] ??= 'data-' + token(name); }

export function privateCSS(source) {
  const sheet = postcss.parse(source, {map: false});
  const processor = selectorParser(selectors => {
    selectors.walkClasses(node => { node.value = cls(node.value); });
    selectors.walkIds(node => { node.value = id(node.value); });
    selectors.walkAttributes(node => { if (dataNames.includes(node.attribute)) node.attribute = attribute(node.attribute); });
  });
  sheet.walkRules(rule => {
    rule.selector = processor.processSync(rule.selector);
  });
  return sheet.toString();
}

export function privateJS(source) {
  const changes = [];
  let dynamic = false;
  const replace = (node, value) => changes.push([node.start, node.end, value]);
  const sourceOf = node => source.slice(node.start, node.end);
  function classExpression(node) {
    if (typeof node.value === 'string') return JSON.stringify(node.value.replace(/\S+/g, cls));
    if (node.type === 'ConditionalExpression') {
      return '(' + sourceOf(node.test) + '?' + classExpression(node.consequent) + ':' + classExpression(node.alternate) + ')';
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const prefix = typeof node.left.value === 'string' && node.left.value.match(/([\w-]+-)$/);
      if (prefix) {
        dynamic = true;
        return JSON.stringify(node.left.value.slice(0, -prefix[0].length).replace(/\S+/g, cls)) +
          '+__privateToken(' + JSON.stringify(prefix[0]) + '+' + sourceOf(node.right) + ')';
      }
      return '(' + classExpression(node.left) + '+' + classExpression(node.right) + ')';
    }
    if (node.type === 'Identifier' && node.name === 'undefined') return 'undefined';
    dynamic = true;
    return '__privateToken(' + sourceOf(node) + ')';
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    const key = node.key?.name ?? node.key?.value;
    if (node.type === 'Property' && key === 'className') {
      replace(node.value, classExpression(node.value));
      return;
    }
    if (node.type === 'Property' && key === 'id' && typeof node.value.value === 'string') {
      replace(node.value, JSON.stringify(id(node.value.value)));
      return;
    }
    if (node.type === 'CallExpression') {
      const method = node.callee.property?.name, arg = node.arguments[0];
      if (typeof arg?.value === 'string') {
        if (method === 'getElementById') { replace(arg, JSON.stringify(id(arg.value))); return; }
        if (node.callee.object?.property?.name === 'classList') { replace(arg, JSON.stringify(cls(arg.value))); return; }
      }
    }
    if (node.type === 'Literal' && typeof node.value === 'string' && node.value.includes('data-')) {
      const translated = node.value.replace(/data-[a-z-]+/g, name => dataNames.includes(name) ? attribute(name) : name);
      if (translated !== node.value) replace(node, JSON.stringify(translated));
    }
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else visit(value);
  }
  visit(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
  for (const [from, to, value] of changes.sort((a, b) => b[0] - a[0])) source = source.slice(0, from) + value + source.slice(to);
  if (dynamic) source += '\nconst __privateToken = name => name && (' + token.toString() + ')(name);';
  return source;
}

export function domCatalog() {
  for (const names of Object.values(catalog)) {
    if (new Set(Object.values(names)).size !== Object.keys(names).length) throw new Error('Private DOM name collision');
  }
  return JSON.stringify(catalog, null, 2);
}
