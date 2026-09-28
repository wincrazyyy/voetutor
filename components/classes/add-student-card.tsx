"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Info,
  KeyRound,
  Link2,
  Mail,
  Send,
  UserPlus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserAvatar } from "@/components/ui/user-avatar";
import { CurriculumSearchInput } from "@/components/classes/curriculum-item-row";
import { useStudentsTabSwitch } from "@/components/classes/class-students-tabs";
import { cn } from "@/lib/utils";
import { getDisplayName } from "@/lib/utils/format";
import type { DirectoryStudent } from "@/lib/queries/classes";
import { Spinner } from "@/components/ui/spinner";
import {
  addStudentByEmailAction,
  addStudentByIdAction,
  searchPlatformStudentsAction,
  type PlatformStudent,
} from "@/app/actions/class-roster";
import { inviteStudentAction } from "@/app/actions/class-invites";
import { createStudentAccountAction } from "@/app/actions/student-accounts";

type Tone = "success" | "info" | "error";

const TONE_CLASS: Record<Tone, string> = {
  success: "border-primary/30 bg-primary/5 text-foreground",
  info: "bg-muted text-muted-foreground",
  error: "border-destructive/20 bg-destructive/10 text-destructive",
};

function ToneIcon({ tone }: { tone: Tone }) {
  if (tone === "success") return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />;
  if (tone === "error") return <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />;
  return <Info className="mt-0.5 h-4 w-4 shrink-0" />;
}

type Mode = "existing" | "new";

/** Most results shown at once — typing more of the name narrows it. */
const MAX_RESULTS = 25;
/** The platform search needs at least this many characters (enforced again server-side). */
const MIN_OTHER_QUERY = 3;
const OTHER_SEARCH_DEBOUNCE_MS = 300;

type Scope = "all" | "yours" | "others";

const SCOPES: Array<{ value: Scope; label: string }> = [
  { value: "all", label: "All" },
  { value: "yours", label: "Your students" },
  { value: "others", label: "Other students" },
];

interface RankedStudent extends DirectoryStudent {
  name: string;
  rank: number;
}

/**
 * Name matching for the picker: every typed word must appear in the student's name (so "adr liu" finds
 * "Adrian Liu"). Rank: exact name, then name starts with the query, then any word starts with it, then
 * contains — so the likeliest student is on top and same-name students sit together.
 */
function rankStudents(directory: DirectoryStudent[], query: string): RankedStudent[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return [];
  const tokens = q.split(" ");
  const out: RankedStudent[] = [];
  for (const student of directory) {
    const name = getDisplayName(student.first_name, student.last_name, student.display_name);
    const haystack = [name, student.first_name, student.last_name, student.display_name]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!tokens.every((t) => haystack.includes(t))) continue;
    const lower = name.toLowerCase();
    const rank = lower === q
      ? 0
      : lower.startsWith(q)
        ? 1
        : lower.split(" ").some((w) => w.startsWith(tokens[0]))
          ? 2
          : 3;
    out.push({ ...student, name, rank });
  }
  out.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name) || Number(a.in_this_class) - Number(b.in_this_class));
  return out;
}

/**
 * The "Add a student" card on the class students page. Two modes behind a segmented control:
 * "Find a student" searches the class owner's current students by name (instant, client-side over the
 * get_educator_student_directory list — same-name students are told apart by school, year and the other
 * classes they're in) and adds one with a click. The "Other students" scope searches the rest of VOETutor
 * server-side (search_platform_students: 3+ characters, at most 10, name + photo + masked email only) and
 * INVITES instead of adding — the student accepts or declines on their dashboard, and only then does the
 * educator see their details (admins can add directly). Typing an "@" switches the box to an exact-email
 * add.
 * "New account" provisions a fresh student account via createStudentAccountAction and shows a durable
 * one-click setup link to hand to the student — opening it signs them in and lets them set their own
 * password (no password to type). The link lives only in this component's state until "Done".
 */
export function AddStudentCard({
  classId,
  passes = [],
  directory = [],
  viewerIsAdmin = false,
}: {
  classId: string;
  /** The class's Access Passes; when present, both modes gain an optional Access select. */
  passes?: Array<{ id: string; name: string }>;
  /** The class owner's current students (the "Find a student" search space). */
  directory?: DirectoryStudent[];
  /** Admins add other students directly; educators invite them. */
  viewerIsAdmin?: boolean;
}) {
  const goToTab = useStudentsTabSwitch();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  /* Which specific action is in flight ("add" | "create"), so only the clicked button shows a
     spinner while isPending disables the whole card against concurrent edits. */
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("existing");
  /* "" = full course; otherwise the selected pass id (scoped enrollment). */
  const [accessPassId, setAccessPassId] = useState("");

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [addResult, setAddResult] = useState<{ tone: Tone; text: string } | null>(null);

  /* "Other students" platform search — debounced from the input handler; a sequence number drops
     out-of-order responses so a slow earlier query can never overwrite a newer one. */
  const [others, setOthers] = useState<PlatformStudent[]>([]);
  const [othersFor, setOthersFor] = useState("");
  const [othersLoading, setOthersLoading] = useState(false);
  const [othersError, setOthersError] = useState<string | null>(null);
  const [invitedIds, setInvitedIds] = useState<Set<string>>(new Set());
  const searchSeq = useRef(0);
  const searchTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    },
    [],
  );

  const runOtherSearch = (nextQuery: string, nextScope: Scope) => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    const q = nextQuery.trim();
    const seq = ++searchSeq.current;
    if (nextScope === "yours" || q.includes("@") || q.length < MIN_OTHER_QUERY) {
      setOthers([]);
      setOthersFor("");
      setOthersLoading(false);
      setOthersError(null);
      return;
    }
    setOthersLoading(true);
    searchTimer.current = window.setTimeout(async () => {
      const res = await searchPlatformStudentsAction(classId, q);
      if (seq !== searchSeq.current) return;
      setOthersLoading(false);
      if (res.error) {
        setOthersError(res.error);
        setOthers([]);
      } else {
        setOthersError(null);
        setOthers(res.students ?? []);
      }
      setOthersFor(q);
    }, OTHER_SEARCH_DEBOUNCE_MS);
  };

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [emailExists, setEmailExists] = useState(false);
  const [setup, setSetup] = useState<{ url: string; studentName: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showDetails, setShowDetails] = useState(false);
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [school, setSchool] = useState("");
  const [schoolYear, setSchoolYear] = useState("");
  const [targetGrade, setTargetGrade] = useState("");

  const copy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 2000);
    });
  };

  const trimmedQuery = query.trim();
  const isEmailQuery = trimmedQuery.includes("@");
  const ranked = useMemo(
    () => (isEmailQuery ? [] : rankStudents(directory, trimmedQuery)),
    [directory, isEmailQuery, trimmedQuery],
  );
  const shown = scope === "others" ? [] : ranked.slice(0, MAX_RESULTS);
  const otherRows = scope === "yours" || othersFor !== trimmedQuery ? [] : others;
  const hasSameNames =
    new Set(shown.map((s) => s.name.toLowerCase())).size < shown.length ||
    new Set(otherRows.map((o) => getDisplayName(o.first_name, o.last_name, o.display_name).toLowerCase())).size <
      otherRows.length;
  const otherSearchReady =
    scope !== "yours" && !isEmailQuery && trimmedQuery.length >= MIN_OTHER_QUERY && othersFor === trimmedQuery && !othersLoading;
  const nothingFound =
    !!trimmedQuery &&
    !isEmailQuery &&
    shown.length === 0 &&
    (scope === "yours" || (otherSearchReady && otherRows.length === 0));
  const canCreate = !!firstName.trim() && !!lastName.trim() && !!newEmail.trim();

  /** Shared "Access" select — rendered in both modes, and only when the class has passes. */
  const accessSelect = (idSuffix: string) =>
    passes.length > 0 ? (
      <div className="grid gap-1.5">
        <Label htmlFor={`access-${idSuffix}`}>Access</Label>
        <Select
          value={accessPassId || "full"}
          disabled={isPending}
          onValueChange={(v) => setAccessPassId(v === "full" ? "" : v)}
        >
          <SelectTrigger id={`access-${idSuffix}`} className="w-full sm:w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="full">Full course</SelectItem>
            {passes.map((pass) => (
              <SelectItem key={pass.id} value={pass.id}>
                {pass.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    ) : null;

  const submitPick = (student: RankedStudent) => {
    if (isPending) return;
    setBusy(`pick:${student.student_id}`);
    startTransition(async () => {
      try {
        setAddResult(null);
        const res = await addStudentByIdAction(classId, student.student_id, accessPassId || undefined);
        if (res.error) {
          setAddResult({ tone: "error", text: res.error });
          return;
        }
        if (res.status === "enrolled") {
          setAddResult({ tone: "success", text: `Added ${res.studentName ?? student.name}.` });
          router.refresh();
        } else if (res.status === "already_enrolled") {
          setAddResult({ tone: "info", text: `${res.studentName ?? student.name} is already in this class.` });
        } else {
          setAddResult({ tone: "error", text: "That student can't be added from here any more — refresh and try again." });
        }
      } finally {
        setBusy(null);
      }
    });
  };

  const submitInvite = (student: PlatformStudent) => {
    if (isPending) return;
    const name = getDisplayName(student.first_name, student.last_name, student.display_name);
    setBusy(`invite:${student.student_id}`);
    startTransition(async () => {
      try {
        setAddResult(null);
        if (viewerIsAdmin) {
          const res = await addStudentByIdAction(classId, student.student_id, accessPassId || undefined);
          if (res.error) setAddResult({ tone: "error", text: res.error });
          else if (res.status === "enrolled") {
            setAddResult({ tone: "success", text: `Added ${res.studentName ?? name}.` });
            setInvitedIds((prev) => new Set(prev).add(student.student_id));
            router.refresh();
          } else if (res.status === "already_enrolled") {
            setAddResult({ tone: "info", text: `${name} is already in this class.` });
          } else setAddResult({ tone: "error", text: "That student can't be added." });
          return;
        }
        const res = await inviteStudentAction(classId, student.student_id, accessPassId || undefined);
        if (res.error) {
          setAddResult({ tone: "error", text: res.error });
          return;
        }
        switch (res.status) {
          case "invited":
            setInvitedIds((prev) => new Set(prev).add(student.student_id));
            setAddResult({
              tone: "success",
              text: `Invitation sent to ${name}. They'll see it on their dashboard and can join or decline — it expires in 7 days. You'll find it under Invite links.`,
            });
            router.refresh();
            break;
          case "already_invited":
            setInvitedIds((prev) => new Set(prev).add(student.student_id));
            setAddResult({ tone: "info", text: `${name} already has an open invitation to this class.` });
            break;
          case "already_enrolled":
            setAddResult({ tone: "info", text: `${name} is already in this class.` });
            break;
          case "declined_recently":
            setAddResult({
              tone: "info",
              text: `${name} declined an invitation to this class recently — you can invite them again 30 days after they declined.`,
            });
            break;
          default:
            setAddResult({ tone: "error", text: "That student can't be invited." });
        }
      } finally {
        setBusy(null);
      }
    });
  };

  const submitAdd = () => {
    if (!isEmailQuery || isPending) return;
    setBusy("add");
    startTransition(async () => {
      try {
        setAddResult(null);
        const res = await addStudentByEmailAction(classId, trimmedQuery, accessPassId || undefined);
        if (res.error) {
          setAddResult({ tone: "error", text: res.error });
          return;
        }
        if (res.status === "enrolled") {
          setAddResult({ tone: "success", text: `Added ${res.studentName ?? "student"}.` });
          setQuery("");
          setAccessPassId("");
          router.refresh();
        } else if (res.status === "already_enrolled") {
          setAddResult({
            tone: "info",
            text: `${res.studentName ?? "That student"} is already in this class.`,
          });
        } else {
          setAddResult({ tone: "info", text: "No student account found for this email." });
        }
      } finally {
        setBusy(null);
      }
    });
  };

  const submitCreate = () => {
    if (!canCreate || isPending) return;
    setBusy("create");
    startTransition(async () => {
      try {
        setCreateError(null);
        setEmailExists(false);
        const res = await createStudentAccountAction(classId, {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: newEmail.trim(),
          whatsappNumber: whatsappNumber.trim() || undefined,
          school: school.trim() || undefined,
          schoolYear: schoolYear.trim() || undefined,
          targetGrade: targetGrade.trim() || undefined,
          passId: accessPassId || undefined,
        });
        if (res.error) {
          setCreateError(res.error);
          setEmailExists(res.emailExists === true);
          return;
        }
        if (res.setupUrl) {
          setSetup({ url: res.setupUrl, studentName: res.studentName ?? "the student" });
          router.refresh();
        }
      } finally {
        setBusy(null);
      }
    });
  };

  const switchToExisting = () => {
    setMode("existing");
    setQuery(newEmail.trim());
    setAddResult(null);
    setCreateError(null);
    setEmailExists(false);
  };

  const finishSetup = () => {
    setSetup(null);
    setFirstName("");
    setLastName("");
    setNewEmail("");
    setAccessPassId("");
    setWhatsappNumber("");
    setSchool("");
    setSchoolYear("");
    setTargetGrade("");
    setShowDetails(false);
    setCreateError(null);
    setEmailExists(false);
    setCopiedKey(null);
    router.refresh();
  };

  return (
    <Card className="flex flex-col gap-4 border-border p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <UserPlus className="h-4 w-4 text-primary" />
            Add a student
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === "existing"
              ? "Search by name. Your students are added straight away; other VOETutor students get an invitation they accept. You can also type an exact email."
              : "Create a VOETutor account for a student who doesn't have one. You'll get a link to send them — one click signs them in and lets them set their own password."}
          </p>
        </div>
        <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)} className="w-full min-w-0 sm:w-auto sm:shrink-0">
          <TabsList>
            <TabsTrigger value="existing">Find a student</TabsTrigger>
            <TabsTrigger value="new">New account</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {mode === "existing" ? (
        <>
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              if (isEmailQuery) submitAdd();
            }}
          >
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="roster-find">Student</Label>
              <CurriculumSearchInput
                id="roster-find"
                value={query}
                onChange={(next) => {
                  setQuery(next);
                  setAddResult(null);
                  runOtherSearch(next, scope);
                }}
                placeholder="Search your students by name, or enter an email…"
                label="Search your students by name, or enter an email"
              />
            </div>
            {accessSelect("existing")}
            {isEmailQuery ? (
              <Button
                type="submit"
                loading={busy === "add"}
                disabled={isPending}
                loadingText="Adding student…"
                className="gap-2"
              >
                <Mail className="h-4 w-4" />
                Add by email
              </Button>
            ) : null}
          </form>

          {addResult ? (
            <div
              className={cn(
                "flex items-start gap-2 rounded-md border border-transparent px-3 py-2 text-sm",
                TONE_CLASS[addResult.tone],
              )}
              role="status"
            >
              <ToneIcon tone={addResult.tone} />
              <span>{addResult.text}</span>
            </div>
          ) : null}

          {isEmailQuery ? (
            <p className="text-xs text-muted-foreground">
              Adds the student whose VOETutor account uses exactly this email — for someone who isn&apos;t in
              any of your classes yet.
            </p>
          ) : (
            <>
              <div
                role="group"
                aria-label="Which students to search"
                className="inline-flex h-12 w-full rounded-lg bg-muted p-[3px] sm:h-9 sm:w-fit"
              >
                {SCOPES.map((option) => {
                  const active = scope === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setScope(option.value);
                        setAddResult(null);
                        runOtherSearch(query, option.value);
                      }}
                      className={cn(
                        "flex-1 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:flex-none",
                        active ? "bg-background text-foreground shadow-sm" : "text-foreground/60 hover:text-foreground",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>

              {!trimmedQuery ? (
                <p className="text-xs text-muted-foreground">
                  {scope === "others"
                    ? `Type at least ${MIN_OTHER_QUERY} letters of a name to search other VOETutor students — they'll get an invitation to accept.`
                    : directory.length === 0
                      ? "You don't have any students in your classes yet — search other VOETutor students, type an exact email, or create a new account."
                      : `Type a name to search your ${directory.length} ${directory.length === 1 ? "student" : "students"}${scope === "all" ? " and other VOETutor students" : ""}.`}
                </p>
              ) : nothingFound ? (
                <div className="flex flex-col gap-3 rounded-md border border-dashed border-border px-4 py-4 text-sm">
                  <p className="text-muted-foreground">
                    {scope === "yours"
                      ? <>None of your students match &ldquo;{trimmedQuery}&rdquo;. Try &ldquo;Other students&rdquo;, type their exact email, or send an invite link.</>
                      : <>No students on VOETutor match &ldquo;{trimmedQuery}&rdquo;. If they don&apos;t have an account yet, create one under &ldquo;New account&rdquo; or send them an invite link.</>}
                  </p>
                  {goToTab ? (
                    <div>
                      <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => goToTab("invites")}>
                        <Link2 className="h-4 w-4" />
                        Send an invite link
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <p className="sr-only" aria-live="polite">
                    {`${shown.length + otherRows.length} ${shown.length + otherRows.length === 1 ? "student matches" : "students match"}`}
                  </p>
                  {hasSameNames ? (
                    <p className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      More than one student has this name — check their details before adding or inviting.
                    </p>
                  ) : null}

                  {scope !== "others" && shown.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      {scope === "all" ? (
                        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          Your students
                        </h3>
                      ) : null}
                      <ul className="divide-y divide-border/60 overflow-hidden rounded-md border border-border">
                        {shown.map((student) => {
                          const detail = [student.school, student.school_year].filter(Boolean).join(" · ");
                          return (
                            <li key={student.student_id} className="flex items-center gap-3 px-3 py-2.5">
                              <UserAvatar
                                avatarUrl={student.avatar_url}
                                firstName={student.first_name}
                                lastName={student.last_name}
                                displayName={student.display_name}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold break-words text-foreground">{student.name}</p>
                                <p className="text-xs text-muted-foreground break-words">
                                  {detail || "No school details"}
                                </p>
                                {student.other_classes.length > 0 ? (
                                  <p className="mt-0.5 text-xs text-muted-foreground break-words">
                                    In: {student.other_classes.join(", ")}
                                  </p>
                                ) : null}
                              </div>
                              {student.in_this_class ? (
                                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                                  <Check className="h-3.5 w-3.5" />
                                  <span className="hidden sm:inline">Already in this class</span>
                                  <span className="sm:hidden">Added</span>
                                </span>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="shrink-0 gap-1.5"
                                  loading={busy === `pick:${student.student_id}`}
                                  loadingText="Adding…"
                                  disabled={isPending}
                                  onClick={() => submitPick(student)}
                                  aria-label={`Add ${student.name} to this class`}
                                >
                                  <UserPlus className="h-3.5 w-3.5" />
                                  Add
                                </Button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {ranked.length > shown.length ? (
                        <p className="text-xs text-muted-foreground">
                          Showing {shown.length} of {ranked.length} — keep typing the name to narrow it down.
                        </p>
                      ) : null}
                    </section>
                  ) : null}

                  {scope !== "yours" ? (
                    <section className="flex flex-col gap-1.5">
                      {scope === "all" ? (
                        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          Other students on VOETutor
                        </h3>
                      ) : null}
                      {trimmedQuery.length < MIN_OTHER_QUERY ? (
                        <p className="text-xs text-muted-foreground">
                          Keep typing — at least {MIN_OTHER_QUERY} letters to search other students.
                        </p>
                      ) : othersLoading || othersFor !== trimmedQuery ? (
                        <p className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Spinner className="size-3.5" />
                          Searching VOETutor…
                        </p>
                      ) : othersError ? (
                        <p className="text-xs text-destructive">{othersError}</p>
                      ) : otherRows.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No other students match.</p>
                      ) : (
                        <>
                          <ul className="divide-y divide-border/60 overflow-hidden rounded-md border border-border">
                            {otherRows.map((student) => {
                              const name = getDisplayName(student.first_name, student.last_name, student.display_name);
                              const invited = student.invite_status === "pending" || invitedIds.has(student.student_id);
                              return (
                                <li key={student.student_id} className="flex items-center gap-3 px-3 py-2.5">
                                  <UserAvatar
                                    avatarUrl={student.avatar_url}
                                    firstName={student.first_name}
                                    lastName={student.last_name}
                                    displayName={student.display_name}
                                    size="sm"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-semibold break-words text-foreground">{name}</p>
                                    {student.email_hint ? (
                                      <p className="flex items-center gap-1 text-xs text-muted-foreground">
                                        <Mail className="h-3 w-3 shrink-0" />
                                        <span className="break-all">{student.email_hint}</span>
                                      </p>
                                    ) : null}
                                  </div>
                                  {invited ? (
                                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                                      <Check className="h-3.5 w-3.5" />
                                      {viewerIsAdmin ? "Added" : "Invited"}
                                    </span>
                                  ) : student.invite_status === "declined" && !viewerIsAdmin ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">Declined recently</span>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="shrink-0 gap-1.5"
                                      loading={busy === `invite:${student.student_id}`}
                                      loadingText={viewerIsAdmin ? "Adding…" : "Inviting…"}
                                      disabled={isPending}
                                      onClick={() => submitInvite(student)}
                                      aria-label={viewerIsAdmin ? `Add ${name} to this class` : `Invite ${name} to this class`}
                                    >
                                      {viewerIsAdmin ? <UserPlus className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                                      {viewerIsAdmin ? "Add" : "Invite"}
                                    </Button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                          <p className="text-xs text-muted-foreground">
                            {viewerIsAdmin
                              ? "As an admin you can add these students directly."
                              : "Invited students choose to join from their dashboard — you'll see their details once they do."}
                          </p>
                        </>
                      )}
                    </section>
                  ) : null}
                </div>
              )}
            </>
          )}
        </>
      ) : setup ? (
        <div className="flex flex-col gap-3 rounded-md border border-primary/30 bg-primary/5 p-4">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
            <span className="text-sm font-semibold text-foreground">
              Account created for {setup.studentName}
            </span>
          </div>

          <div className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2">
            <code className="min-w-0 flex-1 truncate text-xs text-foreground">{setup.url}</code>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 gap-1.5"
              onClick={() => copy("link", setup.url)}
            >
              {copiedKey === "link" ? (
                <>
                  <Check className="h-3.5 w-3.5 text-primary" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy link
                </>
              )}
            </Button>
          </div>

          <div className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Send this link to the student. Opening it signs them in and asks them to set their own
              password — no email or password to type. The link stays valid until they set their
              password.
            </span>
          </div>

          <div>
            <Button onClick={finishSetup}>Done</Button>
          </div>
        </div>
      ) : (
        <>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submitCreate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="new-first-name">First name</Label>
                <Input
                  id="new-first-name"
                  value={firstName}
                  maxLength={100}
                  disabled={isPending}
                  placeholder="Alex"
                  onChange={(e) => {
                    setFirstName(e.target.value);
                    setCreateError(null);
                    setEmailExists(false);
                  }}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="new-last-name">Last name</Label>
                <Input
                  id="new-last-name"
                  value={lastName}
                  maxLength={100}
                  disabled={isPending}
                  placeholder="Chan"
                  onChange={(e) => {
                    setLastName(e.target.value);
                    setCreateError(null);
                    setEmailExists(false);
                  }}
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="new-email">Email</Label>
              <Input
                id="new-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                value={newEmail}
                maxLength={255}
                disabled={isPending}
                placeholder="student@example.com"
                onChange={(e) => {
                  setNewEmail(e.target.value);
                  setCreateError(null);
                  setEmailExists(false);
                }}
              />
              <p className="text-xs text-muted-foreground">
                Use the student&apos;s real email — it&apos;s their sign-in and the only way they can
                reset a forgotten password.
              </p>
            </div>

            <div className="grid gap-3 border-t border-border pt-4">
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                className="relative flex items-center gap-1.5 self-start text-sm font-medium text-muted-foreground outline-none after:absolute after:-inset-3 after:content-[''] hover:text-foreground"
              >
                {showDetails ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
                Student details (optional)
              </button>
              {showDetails ? (
                <div className="grid gap-4">
                  <p className="text-xs text-muted-foreground">
                    Pre-fill anything you already have — for example when migrating a student from
                    another platform. Leave blank otherwise; the student can add these later from their
                    Settings.
                  </p>
                  <div className="grid gap-1.5">
                    <Label htmlFor="new-whatsapp">WhatsApp number</Label>
                    <Input
                      id="new-whatsapp"
                      type="tel"
                      inputMode="tel"
                      maxLength={50}
                      placeholder="+852 1234 5678"
                      value={whatsappNumber}
                      disabled={isPending}
                      onChange={(e) => setWhatsappNumber(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="new-school">Name of school</Label>
                      <Input
                        id="new-school"
                        maxLength={200}
                        value={school}
                        disabled={isPending}
                        onChange={(e) => setSchool(e.target.value)}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="new-school-year">School year</Label>
                      <Input
                        id="new-school-year"
                        maxLength={60}
                        placeholder="e.g. Year 12 / DP1"
                        value={schoolYear}
                        disabled={isPending}
                        onChange={(e) => setSchoolYear(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="new-target">Target grade</Label>
                    <Input
                      id="new-target"
                      maxLength={100}
                      placeholder="e.g. 7 or 40/45"
                      value={targetGrade}
                      disabled={isPending}
                      onChange={(e) => setTargetGrade(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {accessSelect("new")}

            <div>
              <Button
                type="submit"
                loading={busy === "create"}
                disabled={isPending || !canCreate}
                loadingText="Creating account…"
                className="w-full gap-2 sm:w-auto"
              >
                <KeyRound className="h-4 w-4" />
                Create account
              </Button>
            </div>
          </form>

          {createError ? (
            <div className="flex items-start gap-2 rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {createError}
                {emailExists ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="font-semibold underline underline-offset-2 outline-none hover:text-foreground"
                      onClick={switchToExisting}
                    >
                      Add them with Find a student
                    </button>
                  </>
                ) : null}
              </span>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}
