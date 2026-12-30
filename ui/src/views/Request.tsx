import { useState } from 'react';
import { isLongRequest } from '../lib/answer';
import { Markdown } from './Markdown';

// What the developer asked, as a message: a long one is folded.
export function Request({ prompt }: { prompt: string }) {
  const long = isLongRequest(prompt);
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-[88%] self-end rounded-2xl rounded-br-sm border border-line bg-raised px-4 py-2.5 text-[14px]">
      <div className={long && !open ? 'max-h-36 overflow-hidden [mask-image:linear-gradient(#000_55%,transparent)]' : ''}>
        <Markdown>{prompt}</Markdown>
      </div>
      {long && (
        <button onClick={() => setOpen(!open)} className="mt-1 text-[13px] text-accent hover:underline">
          {open ? 'mostrar menos' : 'mostrar tudo'}
        </button>
      )}
    </div>
  );
}
