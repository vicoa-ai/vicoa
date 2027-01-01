'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/auth/supabase-client';
import { isBuiltinAuth } from '@/lib/auth/auth-provider';
import { getBuiltinClaims, getBuiltinToken } from '@/lib/auth/builtin-client';
import { leaveRejectedSession } from '@/lib/auth/rejected-session';
import { Button } from '@/components/ui/button';
import { IconSwap } from '@/components/ui/icon-swap';
import posthog from 'posthog-js';
import { CheckCircle, ExternalLink, Copy, Eye, EyeOff } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { MobileDownloadCta } from '@/components/landing/cta/mobile-download-cta';
import { cliCallbackUrl, sendKeyToLocalCli } from '@/lib/cli-connect';

/** The signed-in user, from whichever auth provider this deployment runs. */
type CliAuthIdentity = { id: string; email?: string };

function builtinIdentity(): CliAuthIdentity | null {
  const claims = getBuiltinClaims();
  return claims ? { id: claims.sub, email: claims.email } : null;
}

async function supabaseIdentity(): Promise<CliAuthIdentity | null> {
  const { data: { session } } = await createClient().auth.getSession();
  return session ? { id: session.user.id, email: session.user.email } : null;
}

const scrollbarHiddenStyle = `
  .scrollbar-hidden::-webkit-scrollbar {
    display: none;
  }
  .scrollbar-hidden {
    -ms-overflow-style: none;
    scrollbar-width: none;
  }
`;

function maskApiKey(apiKey: string) {
  if (apiKey.length <= 8) return '*'.repeat(apiKey.length);
  return apiKey.slice(0, 4) + '*'.repeat(apiKey.length - 8) + apiKey.slice(-4);
}

type ApiKeyRowProps = {
  apiKey: string;
  shown: boolean;
  copied: boolean;
  onToggleShown: () => void;
  onCopy: () => void;
};

function ApiKeyRow({ apiKey, shown, copied, onToggleShown, onCopy }: ApiKeyRowProps) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 font-mono text-sm bg-muted rounded-md overflow-x-auto scrollbar-hidden h-12 flex items-center px-3">
        <div className="whitespace-nowrap">
          {shown ? apiKey : maskApiKey(apiKey)}
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={onToggleShown}
        className="h-12 w-12"
      >
        <IconSwap
          active={shown}
          from={<Eye className="h-4 w-4" />}
          to={<EyeOff className="h-4 w-4" />}
        />
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={onCopy}
        className="h-12 w-12"
      >
        <IconSwap
          active={copied}
          from={<Copy className="h-4 w-4" />}
          to={<CheckCircle className="h-4 w-4 text-green-500" />}
        />
      </Button>
    </div>
  );
}

/** Generate API Key, then the key to paste into the CLI's terminal. */
function ApiKeyOption({
  apiKey,
  generating,
  onGenerate,
  ...row
}: Omit<ApiKeyRowProps, 'apiKey'> & {
  apiKey: string | null;
  generating: boolean;
  onGenerate: () => void;
}) {
  if (apiKey) {
    return (
      <div className="motion-swap-in space-y-3 pt-4">
        <p className="text-sm text-muted-foreground text-left">
          Copy this API key and paste it in your terminal:
        </p>
        <ApiKeyRow apiKey={apiKey} {...row} />
      </div>
    );
  }
  return (
    <Button
      onClick={onGenerate}
      variant="outline"
      className="w-full h-12 text-base font-medium"
      disabled={generating}
    >
      {generating ? (
        <>
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-2"></div>
          Generating...
        </>
      ) : (
        <>
          <Copy className="h-4 w-4 mr-2" />
          Generate API Key
        </>
      )}
    </Button>
  );
}

function AuthPageLogo() {
  return (
    <div className="flex justify-center mb-8">
      <Link href="/">
        <Image
          src="/images/vicoa-light.webp"
          alt="Vicoa Logo"
          width={0}
          height={0}
          sizes="100vw"
          priority
          className="h-12 w-auto opacity-90 hover:opacity-100 transition-opacity"
        />
      </Link>
    </div>
  );
}

/**
 * Where Connect stands: `pending` while the key is made and handed to the CLI,
 * `slow` once that has taken longer than the hint delay, then what the call to
 * the CLI settled on.
 */
type ConnectState = 'idle' | 'pending' | 'slow' | 'connected' | 'unreachable';

function CliAuthContent() {
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [connectState, setConnectState] = useState<ConnectState>('idle');
  const [copyingKey, setCopyingKey] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [generatedApiKey, setGeneratedApiKey] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  
  const port = searchParams.get('port');
  const state = searchParams.get('state');

  useEffect(() => {
    checkAuthentication();

    // If this is a new sign-up arriving via CLI auth, preserve the onboarding flag
    // so the dashboard shows it after CLI auth completes.
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('new_user') === '1') {
      sessionStorage.setItem('vicoa_show_onboarding', 'true');
      urlParams.delete('new_user');
      const newSearch = urlParams.toString();
      window.history.replaceState({}, '', window.location.pathname + (newSearch ? '?' + newSearch : ''));
    }
  }, []);

  const checkAuthentication = async () => {
    let hasSession = false;
    try {
      const identity = isBuiltinAuth()
        ? builtinIdentity()
        : await supabaseIdentity();

      if (identity) {
        hasSession = true;
        // Identify with the user's UUID before firing the page-view event so it
        // is attributed to the identified person (and merges cross-surface with the
        // mobile app), instead of an anonymous distinct_id.
        posthog.identify(identity.id, { email: identity.email });
        setAuthenticated(true);
      } else {
        setAuthenticated(false);
      }
    } catch (err) {
      setError('Failed to check authentication status');
    } finally {
      posthog.capture('cli_auth_page_viewed', { has_port: !!port, authenticated: hasSession });
      setLoading(false);
    }
  };

  const handleAuthenticateLocalCLI = async () => {
    if (!port || !state) {
      setError('Missing port or state parameters');
      return;
    }

    posthog.capture('cli_connect_clicked', { method: 'auto' });

    try {
      setConnectState('pending');

      const response = await fetch('/api/cli-auth/generate-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        if (response.status === 401) await leaveRejectedSession(getBuiltinToken());
        throw new Error('Failed to generate API key');
      }

      const { apiKey } = await response.json();

      const outcome = await sendKeyToLocalCli(cliCallbackUrl(port, apiKey, state), {
        onSlow: () => {
          posthog.capture('cli_connect_result', { reached: 'slow' });
          setConnectState('slow');
        },
      });
      posthog.capture('cli_connect_result', { reached: outcome === 'connected' });
      setConnectState(outcome);
    } catch (err) {
      setConnectState('idle');
      setError(err instanceof Error ? err.message : 'Failed to authenticate CLI');
    }
  };

  const handleSignIn = () => {
    // Redirect to sign-in page, then return here
    const returnUrl = encodeURIComponent(window.location.href);
    window.location.href = `/sign-in?redirect=${returnUrl}`;
  };

  const handleGenerateApiKey = async () => {
    posthog.capture('cli_connect_clicked', { method: 'manual' });
    try {
      setCopyingKey(true);
      
      const response = await fetch('/api/cli-auth/generate-key', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        if (response.status === 401) await leaveRejectedSession(getBuiltinToken());
        throw new Error('Failed to generate API key');
      }

      const { apiKey } = await response.json();
      setGeneratedApiKey(apiKey);
      
    } catch (err) {
      setError('Failed to generate API key');
    } finally {
      setCopyingKey(false);
    }
  };

  const handleCopyApiKey = async () => {
    if (!generatedApiKey) return;
    
    try {
      await navigator.clipboard.writeText(generatedApiKey);
      setCopiedKey(true);
      
      setTimeout(() => setCopiedKey(false), 2000);
      
    } catch (err) {
      setError('Failed to copy API key to clipboard');
    }
  };

  const apiKeyOption = (
    <ApiKeyOption
      apiKey={generatedApiKey}
      generating={copyingKey}
      onGenerate={handleGenerateApiKey}
      shown={showApiKey}
      copied={copiedKey}
      onToggleShown={() => setShowApiKey(!showApiKey)}
      onCopy={handleCopyApiKey}
    />
  );

  if (connectState === 'connected') {
    return (
      <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-8 lg:px-16 bg-background">
        <div className="mx-auto w-full max-w-4xl text-center">
          <AuthPageLogo />
          <h2 className="text-foreground text-3xl mt-10">
            Your computer is connected
          </h2>
          <p className="text-muted-foreground text-base mt-4">
            The Vicoa CLI on this computer is signed in. Start a session to put an agent to work on it.
          </p>
          <Button asChild className="h-12 px-8 text-base font-medium mt-8">
            <Link href="/dashboard/sessions/new">Start a session</Link>
          </Button>
          <MobileDownloadCta
            title="Download Vicoa on Your Phone"
            text="Login with the same account to run a team of coding agents on the go."
          />
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
          <AuthPageLogo />
          <div className="flex items-center justify-center space-x-2 mt-4">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
            <span className="text-sm text-muted-foreground">Verifying...</span>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
          <AuthPageLogo />
          <h2 className="text-xl text-destructive mb-2">Authentication Failed</h2>
          <p className="text-sm text-muted-foreground mb-6">There was a problem with the authentication process</p>
          <div className="bg-destructive/5 border border-destructive/20 rounded-lg p-4 mb-6 text-left">
            <p className="text-sm text-destructive/90">{error}</p>
          </div>
          <div className="flex flex-col gap-2 max-w-xs mx-auto">
            <Button onClick={() => window.location.reload()} className="w-full">
              Try Again
            </Button>
            <Button onClick={() => window.location.href = '/'} variant="outline" className="w-full">
              Return to Home
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (connectState === 'pending' || connectState === 'slow') {
    return (
      <>
        <style dangerouslySetInnerHTML={{ __html: scrollbarHiddenStyle }} />
        <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
          <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
            <AuthPageLogo />
            <div className="flex items-center justify-center space-x-2 mt-4">
              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
              <span className="text-sm text-muted-foreground">Connecting to the Vicoa CLI...</span>
            </div>
            {connectState === 'slow' && (
              <div className="motion-swap-in space-y-4 mt-8 text-left">
                <p className="text-sm text-muted-foreground">
                  Still waiting for the CLI on this computer. If your browser asks to allow a connection to it, allow it.
                </p>
                <p className="text-sm text-muted-foreground">
                  If the CLI runs on another machine, such as a server over SSH, use an API key instead:
                </p>
                {apiKeyOption}
              </div>
            )}
          </div>
        </div>
      </>
    );
  }

  if (connectState === 'unreachable') {
    return (
      <>
        <style dangerouslySetInnerHTML={{ __html: scrollbarHiddenStyle }} />
        <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
          <div className="sm:mx-auto sm:w-full sm:max-w-md">
            <AuthPageLogo />
            <h2 className="text-center text-2xl text-foreground mb-4">
              Couldn&apos;t reach the Vicoa CLI on this computer
            </h2>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                If the CLI runs on another machine, such as a server over SSH, connect it with an API key: generate one here and paste it into that terminal.
              </p>
              {apiKeyOption}
              <p className="text-sm text-muted-foreground pt-2">
                If the CLI runs on this computer, check that it is still waiting in your terminal. If it stopped, run it again and open the new link it prints.
              </p>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: scrollbarHiddenStyle }} />
      <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
        <div className="sm:mx-auto sm:w-full sm:max-w-lg">
          <AuthPageLogo />
          <h2 className="text-center text-3xl text-foreground mb-2">Connect Vicoa CLI</h2>
          <p className="text-center text-base text-muted-foreground mb-8">
            Connect Vicoa CLI to securely remote control your coding agents
          </p>
        </div>

        <div className="sm:mx-auto sm:w-full sm:max-w-md">
            {!authenticated ? (
              <div className="text-center space-y-6">
                <Button onClick={handleSignIn} className="w-full h-12 text-base">
                  <ExternalLink className="h-5 w-5 mr-2" />
                  Sign In to Continue
                </Button>
                
                <p className="text-xs text-muted-foreground">
                  You'll be redirected back here after signing in
                </p>
              </div>
            ) : (
              <div className="space-y-8">
              
              {/* Permissions List */}
              {/* <div className="space-y-4">
                <div className="mb-6">
                  <h3 className="text-lg text-muted-foreground uppercase tracking-wide mb-6">
                    Your Account Will Be Used To:
                  </h3>
                </div>
                
                <div className="space-y-4">
                  <div className="flex items-start space-x-4">
                    <div className="flex-shrink-0 mt-1">
                      <CheckCircle className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <p className="text-foreground font-medium">Access your Vicoa profile information</p>
                    </div>
                  </div>
                  
                  <div className="flex items-start space-x-4">
                    <div className="flex-shrink-0 mt-1">
                      <CheckCircle className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <p className="text-foreground font-medium">Execute commands on your behalf</p>
                    </div>
                  </div>
                  
                  <div className="flex items-start space-x-4">
                    <div className="flex-shrink-0 mt-1">
                      <CheckCircle className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <p className="text-foreground font-medium">Your privacy settings apply to CLI sessions</p>
                    </div>
                  </div>
                </div>
              </div> */}

              {/* Action Buttons */}
              <div className="space-y-4 pt-4">
                {port ? (
                  <>
                    <Button 
                      onClick={handleAuthenticateLocalCLI}
                      className="w-full h-12 text-base font-medium"
                      disabled={loading}
                    >
                      {loading ? (
                        <>
                          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                          Connecting...
                        </>
                      ) : (
                        'Connect'
                      )}
                    </Button>
                    
                    {apiKeyOption}
                  </>
                ) : (
                  <>
                    {generatedApiKey ? (
                      <div className="motion-swap-in space-y-3">
                        <p className="text-sm text-muted-foreground text-left">
                          Copy this API key and paste it in your terminal
                        </p>
                        <ApiKeyRow
                          apiKey={generatedApiKey}
                          shown={showApiKey}
                          copied={copiedKey}
                          onToggleShown={() => setShowApiKey(!showApiKey)}
                          onCopy={handleCopyApiKey}
                        />
                        <p className="text-xs text-muted-foreground text-left">
                          Or use CLI: <code className="px-1 py-0.5 bg-muted rounded">vicoa auth --api-key [YOUR_KEY]</code>
                        </p>
                      </div>
                    ) : (
                      <Button 
                        onClick={handleGenerateApiKey}
                        className="w-full h-12 text-base font-medium"
                        disabled={copyingKey}
                      >
                        {copyingKey ? (
                          <>
                            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                            Generating...
                          </>
                        ) : (
                          'Generate API Key'
                        )}
                      </Button>
                    )}
                  </>
                )}
                
                {!generatedApiKey && (
                  <Button 
                    onClick={() => window.close()}
                    variant="ghost" 
                    className="w-full h-12 text-base text-muted-foreground hover:text-foreground"
                  >
                    Decline
                  </Button>
                )}
              </div>

              {/* Help text for manual usage */}
              {!port && (
                <div className="text-center pt-4 border-t border-border">
                  <p className="text-sm text-muted-foreground mb-2">
                    For manual setup or remote usage
                  </p>
                  <p className="text-xs text-muted-foreground">
                    The API key will be copied to your clipboard. Use it with: 
                    <code className="ml-1 px-1 py-0.5 bg-muted rounded text-xs">vicoa auth --api-key [YOUR_KEY]</code>
                  </p>
                </div>
              )}
              </div>
            )}
        </div>
      </div>
    </>
  );
}

export default function CliAuthPage() {
  return (
    <Suspense fallback={
      <div className="min-h-[100dvh] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 bg-background">
        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
          <AuthPageLogo />
          <div className="flex items-center justify-center space-x-2 mt-4">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
            <span className="text-sm text-muted-foreground">Loading...</span>
          </div>
        </div>
      </div>
    }>
      <CliAuthContent />
    </Suspense>
  );
}
