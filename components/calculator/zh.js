// Translate the embedded Calc controls while leaving mathematical expressions and saved history intact.
const labels = {
  'Calc': '科学计算器', 'Theme': '切换主题', 'History': '历史记录', 'Expression': '算式',
  'Trigonometry': '三角函数', 'Functions': '科学函数', 'Constants': '常数',
  'Complex, bases and bitwise': '复数、进制与位运算', 'Graph': '绘图', 'Matrix': '矩阵',
  'Stats': '统计', 'Solve': '方程', 'Units': '单位换算', 'Base': '进制',
  'Plot': '绘图', 'Zoom in': '放大', 'Zoom out': '缩小', 'Reset view': '复位',
  'Calculate': '计算', 'Matrix A': '矩阵 A', 'Matrix B': '矩阵 B', 'Pick an operation.': '请选择运算。',
  'Data (X)': '数据（X）', 'Y values for regression (optional)': '回归用 Y 值（选填）',
  'Enter numbers separated by commas or spaces.': '输入数据，用半角逗号或空格分隔。',
  'Find roots': '求根', 'Solve system': '求解方程组', 'System matrix A': '系数矩阵 A', 'Right side b': '常数向量 b',
  'Polynomial coefficients, highest power first': '多项式系数，按降幂排列', 'Solves A·x = b.': '求解 A·x = b。',
  'Category': '类别', 'Value': '数值', 'From': '原单位', 'To': '目标单位', 'Number': '数值', 'Input base': '输入进制',
  'Clear': '清空', 'Copy': '复制', 'Export CSV': '导出 CSV',
  'Your calculations appear here. Select one to reuse it.': '完成计算后，可在这里点选历史算式。',
  'Drag to pan, scroll to zoom, hover to trace.': '拖动平移，滚动缩放，移动指针查看坐标。',
  'Enter = equals · Esc clears · Alt+1–4 memory': '回车计算 · Esc 清除 · Alt+1～4 操作存储器',
  'Bitwise operators (AND, OR, XOR, NOT, <<, >>) are on the scientific panel.': '位运算符可在科学函数面板中选择。'
};
function translate(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue.trim();
    if (Object.hasOwn(labels, text) && !node.parentElement?.closest('#history,#result,#defined,option,script,style')) node.nodeValue = labels[text];
  } else if (node.nodeType === Node.ELEMENT_NODE && !node.matches('script,style')) {
    for (const child of node.childNodes) translate(child);
  }
}
document.getElementById('expr').placeholder = '输入算式或点击按键';
translate(document.body);
new MutationObserver(changes => {
  for (const change of changes) {
    if (change.type === 'characterData') translate(change.target);
    else for (const node of change.addedNodes) translate(node);
  }
}).observe(document.body, { subtree: true, childList: true, characterData: true });

// Calc updates MR's native title each time memory changes. Keep the live value in the Chinese timed hint.
const recall = document.querySelector('[data-act="mr"]');
function updateMemoryHint() {
  if (!recall.hasAttribute('title')) return;
  recall.dataset.memoryValue = '当前存储值为 ' + recall.title.replace(/^Memory:\s*/, '') + '。';
  recall.removeAttribute('title');
}
updateMemoryHint();
new MutationObserver(updateMemoryHint).observe(recall, { attributes: true, attributeFilter: ['title'] });
