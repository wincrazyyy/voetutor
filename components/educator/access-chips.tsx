import { cn } from "@/lib/utils";
import type { StudentAccess } from "@/lib/queries/class-access";

/**
 * A student's content access in one class, as chips: "Full access" (the whole curriculum), one gold
 * chip per Access Pass they hold, or "Restricted · no passes" when a scoped student holds none (they
 * see no lessons at all). Shared by the student insight header, the statistics "By student" rows and
 * the per-lesson viewer rows so the access vocabulary never drifts. Server-safe (no hooks).
 */
export function AccessChips({ access, className }: { access: StudentAccess; className?: string }) {
  const chip = "inline-flex items-center rounded-full px-2 py-0.5 text-xs md:text-[10px] font-semibold";
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1.5", className)}>
      {access.scope === "full" ? (
        <span className={cn(chip, "bg-muted uppercase tracking-wider text-muted-foreground")}>Full access</span>
      ) : access.passes.length === 0 ? (
        <span className={cn(chip, "bg-destructive/10 uppercase tracking-wider text-destructive")}>
          Restricted · no passes
        </span>
      ) : (
        access.passes.map((pass) => (
          <span
            key={pass.id}
            title={`Access Pass: ${pass.name}`}
            className={cn(chip, "min-w-0 max-w-[14rem] bg-gold/10 text-gold")}
          >
            <span className="sr-only">Access Pass: </span>
            <span className="truncate">{pass.name}</span>
          </span>
        ))
      )}
    </span>
  );
}
