// 虚构样本 —— Q2 裁定第二层：评测脚本读文件后再剥一次「虚构样本」标记行（第一层是文件本身的放置规则：md 首行 HTML 注释、txt 末行）
export function stripMarker(text) {
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  const isMarker = l => /^\s*<!--\s*虚构样本\s*-->\s*$/.test(l) || /^\s*#?\s*虚构样本\s*$/.test(l) || /^\s*（本文件为虚构样本[^）]*）\s*$/.test(l);
  return lines.filter(l => !isMarker(l)).join('\n');
}
