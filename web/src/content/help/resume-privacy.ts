/**
 * 简历隐私帮助正文。照抄运营稿 docs/help/简历隐私怎么处理.md（仓库外）。
 * 正文豁免附录 F，不新增文案 key。改稿时整段替换，保持逐字一致。
 */
export const RESUME_PRIVACY_MARKDOWN = `# 简历隐私怎么处理

**简历原文件会被删掉吗？**
会。去除个人信息后立即删除原文件；如果格式读不出来，原文件最多保留 24 小时，然后删除。

**AI 能看到我的手机号和邮箱吗？**
看不到。简历会先自动去掉个人信息（姓名、手机、邮箱、证件号、住址），再交给 AI 服务商 xAI（美国）处理。检索用的文本向量也是基于去除个人信息后的内容生成的。

**一定能去干净吗？**
手机、邮箱、证件号如果没去掉，系统会直接删除这份文件，不会交给 AI。这次会先按「没有简历」来分析，分析成功照常计 1 次岗位解析。删掉这些信息后点「重新上传」，上传不扣次数，之后这张卡可以免费重新生成一次。姓名和住址有些写法（拼音、英文名、正文里提到的地址）可能漏掉，所以请不要在自述里填写不想被处理的个人信息。

**数据存在哪里？**
存在新加坡（Supabase / Vercel）。

**生成的 PPT 能保存多久？**
文件保留 30 天。生成后 7 天内可以下载，每次点击都会生成一条短时有效的链接。超过 7 天后下载入口会关闭，页面会提示「下载入口已关闭（生成超过 7 天），请重新生成」。

**怎么删除数据或注销账号？**
删除简历后，已建岗位卡里保存的简历内容不会一起删除，如需删除请删掉对应的岗位卡。你可以在产品内删除你的内容。如需注销账号，请发邮件到 mzpppplz@163.com，我们核实后在 7 个工作日内处理。注销后数据会被删除，无法恢复。

有其他问题，请联系 mzpppplz@163.com。
`;

export interface ResumePrivacyQa {
  question: string;
  answer: string;
}

export interface ResumePrivacyDoc {
  title: string;
  qa: ResumePrivacyQa[];
  more: string;
}

/** 把运营稿拆成标题、6 问和收尾句。标记只用于分段，不改字。 */
export function parseResumePrivacyMarkdown(markdown: string): ResumePrivacyDoc {
  const blocks = markdown.replace(/\n$/, '').split('\n\n');
  const titleBlock = blocks[0] ?? '';
  if (!titleBlock.startsWith('# ')) throw new Error('resume privacy help: missing title');
  const title = titleBlock.slice(2);
  const qa: ResumePrivacyQa[] = [];
  let more = '';
  for (const block of blocks.slice(1)) {
    if (block.startsWith('**')) {
      const close = block.indexOf('**', 2);
      const nl = block.indexOf('\n', close);
      if (close < 0 || nl < 0) throw new Error('resume privacy help: bad question');
      qa.push({ question: block.slice(2, close), answer: block.slice(nl + 1) });
    } else if (more) {
      throw new Error('resume privacy help: extra block');
    } else {
      more = block;
    }
  }
  if (qa.length !== 6 || !more) throw new Error('resume privacy help: expected 6 questions');
  return { title, qa, more };
}

export function resumePrivacyBlocks(doc: ResumePrivacyDoc): string[] {
  return [doc.title, ...doc.qa.flatMap((item) => [item.question, item.answer]), doc.more];
}
