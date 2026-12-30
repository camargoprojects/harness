import { createElement } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { codeSpans, protectGlobs } from '../lib/markdown';

const CODE = 'rounded-[5px] border border-line bg-raised px-1 py-px font-mono text-[0.88em] break-words';
const LINK = 'text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent';

// The element react-markdown asked for, with our classes; its `node` (the syntax tree) must not reach the DOM.
function styled(tag: string, className: string, extra: object = {}) {
  return (props: { node?: unknown; className?: string | undefined }) => {
    const rest = { ...props };
    delete rest.node;
    return createElement(tag, { ...rest, ...extra, className: [className, props.className].filter(Boolean).join(' ') });
  };
}

// react-markdown never renders raw HTML. Images become links: the panel loads nothing from other sites.
const components: Components = {
  h1: styled('h2', 'mt-7 mb-3 text-[19px] leading-snug font-semibold first:mt-0'),
  h2: styled('h3', 'mt-6 mb-2 text-[15px] font-semibold first:mt-0'),
  h3: styled('h4', 'mt-5 mb-1.5 font-semibold first:mt-0'),
  p: styled('p', 'my-2.5 first:mt-0 last:mb-0'),
  ul: styled('ul', 'my-2.5 list-disc space-y-1 pl-5 marker:text-fg-subtle'),
  ol: styled('ol', 'my-2.5 list-decimal space-y-1 pl-5 marker:text-fg-subtle'),
  a: styled('a', LINK, { target: '_blank', rel: 'noreferrer' }),
  img: ({ src, alt }) => (
    <a className={LINK} target="_blank" rel="noreferrer" href={typeof src === 'string' ? src : undefined}>
      {alt || 'imagem'}
    </a>
  ),
  code: styled('code', CODE),
  pre: styled('pre', 'my-3 overflow-x-auto rounded-lg border border-line bg-raised px-3 py-2 text-[13px] [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0'),
  blockquote: styled('blockquote', 'my-3 border-l-2 border-line-strong pl-3 text-fg-muted'),
  hr: styled('hr', 'my-5 border-line'),
  table: styled('table', 'my-3 block max-w-full overflow-x-auto border-collapse text-[13px]'),
  th: styled('th', 'border border-line bg-raised px-2.5 py-1.5 text-left font-semibold'),
  td: styled('td', 'border border-line px-2.5 py-1.5 align-top'),
};

export function Markdown({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`leading-relaxed break-words [&_.task-list-item]:-ml-5 [&_.task-list-item]:list-none ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {protectGlobs(children)}
      </ReactMarkdown>
    </div>
  );
}

// One line a model wrote (a step, a criterion, a risk): only its `code` is marked, the rest is shown as written.
export function Inline({ children }: { children: string }) {
  return codeSpans(children).map((part, i) =>
    part.code ? (
      <code key={i} className={CODE}>
        {part.text}
      </code>
    ) : (
      part.text
    ),
  );
}
