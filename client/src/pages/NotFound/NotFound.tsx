import { Link } from 'react-router-dom';

const NotFound = () => (
  <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 p-6 text-center">
    <p className="font-mono text-3xl font-semibold text-muted-foreground">404</p>
    <p className="text-sm text-muted-foreground">页面不存在或已被移除</p>
    <Link
      to="/"
      className="mt-2 rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
    >
      返回控制台
    </Link>
  </div>
);

export default NotFound;
