import { Header } from '@/components/layout/Header';

/** Shown when the server refuses the internal documents; no internal content is loaded. */
export function InternalAccessDenied() {
  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="container mx-auto max-w-2xl px-4 py-16 text-center">
        <h1 className="text-lg font-semibold">Restricted</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This internal documentation is available only to the administrator account.
        </p>
      </main>
    </div>
  );
}
