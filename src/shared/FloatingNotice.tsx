import { CheckCheck, Info } from './icons';

export function FloatingNotice({ message, informational = false }: { message: string; informational?: boolean }) {
  const Icon = informational ? Info : CheckCheck;
  return <div className="toast" role="status"><Icon size={16} aria-hidden="true"/>{message}</div>;
}
