import { Sidebar } from "@/components/layout/sidebar";
import { UploadManagerProvider } from "@/components/educator/upload-manager";

export default function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <UploadManagerProvider>
      <div className="flex h-dvh w-full overflow-hidden bg-background">
        <Sidebar />
        {/* `relative` makes main the containing block for absolutely positioned descendants (every
            Tailwind `sr-only` label is one). Without it they resolve against the viewport, escape main's
            scroll clip, and stretch the DOCUMENT — a blank band under the shell on long pages. */}
        <main className="relative flex-1 min-w-0 overflow-y-auto bg-muted/20 pt-14 lg:pt-0">
          {children}
        </main>
      </div>
    </UploadManagerProvider>
  );
}
