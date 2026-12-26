import { getLocale } from './index'

// Choose a document only at creation time. Open drafts belong to the writer.
export function welcomeDocument(): string {
  return getLocale() === 'zh'
    ? `# 欢迎使用 Pica

这篇示例可以直接编辑。点进 **加粗的文字**，看看 Markdown 标记，再把光标移到下一行。

## 写下第一篇文稿

1. 点侧栏的「＋」新建 Markdown 文档。
2. 在「文件」菜单选「打开文件夹…」，把资料和文稿放在同一个工作区。
3. 在文稿上方切换「实时预览」和「源码」，也可以用「分屏」同时查看两种视图。

## 试着改一改

- [x] 打开这篇示例
- [ ] 把这行改成今天要完成的事，再勾选它

> 这一段可以留给你的第一条笔记。
`
    : `# Welcome to Pica

Try editing this page. Click inside the **bold text** to reveal its Markdown, then move the cursor to the next line.

## Start writing

1. Click the + in the sidebar to create a new Markdown document.
2. Choose **File → Open Folder…** to keep your drafts and reference material in one workspace.
3. Switch between **Hybrid** and **Source** above the document, or choose **Split** to see both views together.

## Make it yours

- [x] Open this example
- [ ] Replace this line with a task, then check it off

> Write your first note here.
`
}
