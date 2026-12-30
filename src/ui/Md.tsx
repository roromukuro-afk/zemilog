import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { useMemo } from 'react'
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer') } })
export const mdHtml = (s: string) => DOMPurify.sanitize(marked.parse(s, { async: false, breaks: true, gfm: true }), { FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe'], FORBID_ATTR: ['style'], ADD_ATTR: ['target'] })
export function Md({ text }: { text: string }) {
  const html = useMemo(() => mdHtml(text), [text])
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
}
