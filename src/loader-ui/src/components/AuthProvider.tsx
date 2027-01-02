import { createContext, useContext, useState, useEffect, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { getCurrentUser, logout } from "@/lib/auth";
import { tokenManager } from "@/lib/tokenManager";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface AuthContextType {
  isLoggedIn: boolean;
  isLoading: boolean;
  username: string | null;
}

const AuthContext = createContext<AuthContextType>({
  isLoggedIn: false,
  isLoading: true,
  username: null,
});

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [username, setUsername] = useState<string | null>(null);

  useEffect(() => {
    let settled = false;

    // 超时兜底：5s 后无论结果如何都结束 loading，避免永久卡死
    const timeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        setIsLoading(false);
      }
    }, 5000);

    const autoVerify = async () => {
      try {
        // 先检查本地是否有 token，无 token 直接结束 loading
        const user = await getCurrentUser();
        if (!user || !user.token) {
          if (!settled) {
            settled = true;
            setIsLoading(false);
          }
          return;
        }

        const token = await tokenManager.getAccessToken();
        if (!settled) {
          settled = true;
          if (token) {
            setUsername(user.username);
            setIsLoggedIn(true);
          }
          setIsLoading(false);
        }
      } catch (e) {
        console.warn("[AuthProvider] auto verify failed:", e);
        if (!settled) {
          settled = true;
          setIsLoading(false);
        }
      }
    };

    autoVerify();

    // 注册 refresh 失败监听:任何请求触发 refresh 失败时,自动 logout
    const unregister = tokenManager.onRefreshFailed(async (_err) => {
      if (!settled) {
        settled = true;
        setIsLoading(false);
      }
      setIsLoggedIn(false);
      await logout();
    });

    // 仍监听 ai00-login-success 事件（登录/注册/免登录进入成功后触发）
    const handleLoginSuccess = async () => {
      setIsLoggedIn(true);
      setIsLoading(false);
      try {
        const user = await getCurrentUser();
        if (user) setUsername(user.username);
      } catch {
        // ignore — 用户刚登录,token 应有效
      }
    };

    window.addEventListener("ai00-login-success", handleLoginSuccess);
    return () => {
      settled = true;
      clearTimeout(timeoutId);
      unregister();
      window.removeEventListener("ai00-login-success", handleLoginSuccess);
    };
  }, []);

  useEffect(() => {
    if (!isLoading && !isLoggedIn) void getCurrentWindow().show();
  }, [isLoading, isLoggedIn]);

  return (
    <AuthContext.Provider value={{ isLoggedIn, isLoading, username }}>
      {children}
    </AuthContext.Provider>
  );
}

export function AuthGuard({ children }: { children: ReactNode }) {
  const { isLoggedIn, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="h-full w-full flex items-center justify-center" style={{ background: 'var(--color-bg-primary)' }}>
        <div className="animate-spin w-8 h-8 border-2 rounded-full" style={{ borderColor: 'var(--color-accent-500)', borderTopColor: 'transparent' }} />
      </div>
    );
  }

  if (!isLoggedIn) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}

export function GuestGuard({ children }: { children: ReactNode }) {
  const { isLoggedIn, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="h-full w-full flex items-center justify-center" style={{ background: 'var(--color-bg-primary)' }}>
        <div className="animate-spin w-8 h-8 border-2 rounded-full" style={{ borderColor: 'var(--color-accent-500)', borderTopColor: 'transparent' }} />
      </div>
    );
  }

  if (isLoggedIn) {
    const from = (location.state as { from?: Location })?.from?.pathname || "/";
    return <Navigate to={from} replace />;
  }

  return <>{children}</>;
}
