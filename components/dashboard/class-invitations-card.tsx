"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, MailOpen, Ticket } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { UserAvatar } from "@/components/ui/user-avatar";
import { declineInvitationAction, redeemInviteAction } from "@/app/actions/class-invites";
import type { MyClassInvitation } from "@/lib/queries/class-invites";

const DAY_MS = 86_400_000;

/** "Expires today" / "Expires tomorrow" / "Expires in 5 days" — day granularity keeps SSR and hydration in step. */
function expiryLabel(iso: string): string {
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / DAY_MS);
  if (days <= 0) return "Expires today";
  if (days === 1) return "Expires tomorrow";
  return `Expires in ${days} days`;
}

/**
 * Class invitations an educator sent to this student from Find a student → Other students. Nothing
 * happens until the student chooses: Join redeems the account-bound invite (redeem_class_invite, then
 * lands in the class); Decline stamps it declined (the class can't re-invite them for 30 days). Only
 * after joining does the educator see their details.
 */
export function ClassInvitationsCard({ invitations }: { invitations: MyClassInvitation[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState<Set<string>>(new Set());

  const visible = invitations.filter((inv) => !declined.has(inv.invite_id));
  if (visible.length === 0) return null;

  const join = (invite: MyClassInvitation) => {
    setError(null);
    setBusy(`join:${invite.invite_id}`);
    startTransition(async () => {
      const res = await redeemInviteAction(invite.token);
      if (res?.error) {
        setError(res.error);
        setBusy(null);
      }
    });
  };

  const decline = (invite: MyClassInvitation) => {
    setError(null);
    setBusy(`decline:${invite.invite_id}`);
    startTransition(async () => {
      try {
        const res = await declineInvitationAction(invite.invite_id);
        if (res.error) {
          setError(res.error);
          return;
        }
        setDeclined((prev) => new Set(prev).add(invite.invite_id));
        router.refresh();
      } finally {
        setBusy(null);
      }
    });
  };

  return (
    <Card className="gap-0 overflow-hidden border-primary/30 bg-primary/[0.03] py-0 shadow-sm">
      <div className="flex items-center gap-2 border-b border-border px-5 py-4">
        <MailOpen className="h-5 w-5 text-primary" />
        <h2 className="text-lg font-bold">
          {visible.length === 1 ? "You've been invited to a class" : `You've been invited to ${visible.length} classes`}
        </h2>
      </div>
      {error ? (
        <div className="flex items-start gap-2 border-b border-border bg-destructive/10 px-5 py-3 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      <ul className="divide-y divide-border">
        {visible.map((invite) => (
          <li
            key={invite.invite_id}
            className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-center gap-3">
              <UserAvatar
                avatarUrl={invite.educator_avatar_url}
                firstName={null}
                lastName={null}
                displayName={invite.educator_name}
                size="md"
              />
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground">
                  <span className="font-semibold text-foreground">{invite.educator_name}</span> invited you to
                </p>
                <p className="font-bold break-words text-foreground">{invite.class_title}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {invite.pass_name ? (
                    <span className="inline-flex max-w-[14rem] items-center gap-1 rounded-full bg-gold/10 px-2 py-0.5 font-semibold text-gold">
                      <Ticket className="h-3 w-3 shrink-0" />
                      <span className="truncate">{invite.pass_name}</span>
                    </span>
                  ) : (
                    <span>Full course</span>
                  )}
                  <span aria-hidden>·</span>
                  <span suppressHydrationWarning>{expiryLabel(invite.expires_at)}</span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                onClick={() => join(invite)}
                loading={busy === `join:${invite.invite_id}`}
                loadingText="Joining…"
                disabled={isPending}
                className="flex-1 sm:flex-none"
              >
                Join class
              </Button>
              <Button
                variant="outline"
                onClick={() => decline(invite)}
                loading={busy === `decline:${invite.invite_id}`}
                loadingText="Declining…"
                disabled={isPending}
                className="flex-1 sm:flex-none"
              >
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
