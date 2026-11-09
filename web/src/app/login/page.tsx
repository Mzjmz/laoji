import { isLocalTrial } from '@/server/config/local-trial';
import { LoginScreen } from './_components/LoginScreen';

export const metadata = { title: '登录 · 老己' };

export default function LoginPage() {
  return <LoginScreen localTrial={isLocalTrial(process.env)} />;
}
