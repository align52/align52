import { StillFrame } from '../pages/still-frame.tsx';
import { renderCodeOutput } from './code-output.ts';

export function CodeOutput({
  title,
  source,
  outputMarkup,
  status,
  failed,
}: {
  title: string;
  source: string;
  outputMarkup?: string;
  status?: string;
  failed?: boolean;
}) {
  return <StillFrame title={title} markup={renderCodeOutput(source, outputMarkup, status, failed)} />;
}
