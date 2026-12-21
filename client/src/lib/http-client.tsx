import axios from 'axios';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** 标准开源后端 HTTP 客户端（Vite 开发态自动将 /api 与 /uploads 代理至后端） */
export const axiosForBackend = axios.create({
  baseURL: '',
  timeout: 120_000,
});

export function resolveAppUrl(path: string): string {
  if (!path) return '/';
  if (/^https?:\/\//i.test(path)) return path;
  return path.startsWith('/') ? path : `/${path}`;
}

export interface UniversalLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href?: string;
  to?: string;
  children?: ReactNode;
}

export const UniversalLink = ({
  href,
  to,
  target,
  download,
  children,
  ...rest
}: UniversalLinkProps) => {
  const dest = to ?? href ?? '#';
  const isExternal =
    /^https?:\/\//i.test(dest) ||
    dest.startsWith('/api/') ||
    dest.startsWith('/uploads/') ||
    Boolean(download) ||
    target === '_blank';

  if (isExternal) {
    return (
      <a href={resolveAppUrl(dest)} target={target} download={download} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link to={dest} {...rest}>
      {children}
    </Link>
  );
};
