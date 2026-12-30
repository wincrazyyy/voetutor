import type { Metadata } from "next";
import Link from "next/link";
import { Navbar } from "@/components/layout/navbar";
import { Footer } from "@/components/layout/footer";
import { SUPPORT_EMAIL } from "@/lib/config/contact";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

export const metadata: Metadata = {
  title: "Privacy Policy",
  ...publicPageMetadata({
    title: "Privacy Policy",
    description:
      "How VOETutor collects, uses, stores, and shares your personal data across our video-tutoring platform.",
    path: "/privacy",
  }),
};

const LAST_UPDATED = "28 September 2026";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-3">
      <h2 className="text-xl font-bold text-foreground">{title}</h2>
      <div className="space-y-3 text-sm leading-relaxed text-muted-foreground [&_a]:text-primary [&_a]:font-medium [&_a:hover]:underline">
        {children}
      </div>
    </section>
  );
}

function DataTable({
  rows,
  headers = ["Data", "Why we hold it"],
}: {
  rows: { what: string; why: string }[];
  headers?: [string, string];
}) {
  return (
    <div className="w-full overflow-x-auto rounded-lg border border-border">
      <table className="block w-full text-sm sm:table sm:min-w-[32rem]">
        <thead className="hidden bg-muted/50 sm:table-header-group">
          <tr className="text-left">
            <th className="px-4 py-2.5 font-semibold text-foreground">{headers[0]}</th>
            <th className="px-4 py-2.5 font-semibold text-foreground">{headers[1]}</th>
          </tr>
        </thead>
        <tbody className="block sm:table-row-group">
          {rows.map((row) => (
            <tr key={row.what} className="block border-t border-border align-top sm:table-row">
              <td className="block px-4 pt-3 pb-1 font-medium text-foreground sm:table-cell sm:py-2.5">{row.what}</td>
              <td className="block px-4 pb-3 text-muted-foreground sm:table-cell sm:py-2.5">{row.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PrivacyPolicy() {
  return (
    <main className="min-h-dvh flex flex-col bg-background selection:bg-primary/20">
      <Navbar />

      <article className="w-full max-w-3xl mx-auto px-5 py-12 md:py-16 flex-1">
        <header className="mb-10 space-y-2 border-b border-border pb-8">
          <h1 className="font-serif text-3xl md:text-4xl font-bold tracking-tight text-foreground">Privacy Policy</h1>
          <p className="text-sm text-muted-foreground">Last updated: {LAST_UPDATED}</p>
          <p className="text-sm leading-relaxed text-muted-foreground pt-2">
            VOETutor, operated by WSMath (&ldquo;we&rdquo;, &ldquo;us&rdquo;, &ldquo;the platform&rdquo;), is a premium
            video-tutoring platform for IB students and educators, based in Hong Kong. This policy explains what
            personal data we collect, why we collect it, who we share it with, and the rights you have over it. It
            applies to everyone who creates an account or browses the platform.
          </p>
        </header>

        <div className="space-y-10">
          <Section id="data-you-provide" title="1. Information you give us">
            <p>When you sign up and use VOETutor, you (or, in some cases, your educator) provide:</p>
            <DataTable
              rows={[
                {
                  what: "Account details — first name, last name, display name, email address, password, and an optional profile photo (avatar) you choose to upload.",
                  why: "To create and secure your account, sign you in, and identify you by name and picture across the platform. Your email address is used to sign in and for account emails; it is visible to VOETutor administrators but never to educators or other students. Passwords are stored only as salted hashes by our authentication provider; nobody at VOETutor can see your password.",
                },
                {
                  what: "Your role — whether you sign up as a student or educator.",
                  why: "To determine what you can see and do on the platform.",
                },
                {
                  what: "Student enrolment details (students only, all optional) — WhatsApp number, school, school year, and target grade.",
                  why: "So the educators of the classes you join can support you: understand your level and goals, and contact you about their lessons (for example, to remind you about a lesson you have not watched yet). See “Who can see your information” below for exactly who sees these.",
                },
                {
                  what: "Accounts created by an educator — an educator (or administrator) can create a student account for you, entering your name and email address and, optionally, your enrolment details.",
                  why: "So an educator can enrol you directly after arranging a class with you. You receive a private, single-use setup link (valid for 7 days) to choose your own password; the educator never sees or sets it. You can review and change the details they entered in Settings at any time.",
                },
                {
                  what: "Educator application details (educators only) — gender, WhatsApp number, education and institution, degree, major, graduation year, teaching experience, teaching subjects, and a self-introduction.",
                  why: "So an administrator can review and approve your educator account. Your self-introduction and professional background may be displayed publicly on your educator profile; your WhatsApp number and gender are seen only by administrators and are not published.",
                },
                {
                  what: "Educator public profile and media (educators only) — a profile/masthead photo, gallery images, a headline and role label, subject tags, an hourly rate, exam results, and the structured content of your public profile.",
                  why: "To build and display your public educator profile so prospective students can find and evaluate you. This information is published to promote your classes.",
                },
                {
                  what: "Content you create — forum posts, replies, and upvotes; class announcements, videos, and PDF notes you upload (educators), together with their titles and descriptions; and reports you file against a class.",
                  why: "To operate the discussion, curriculum, moderation, and content features you use.",
                },
                {
                  what: "Testimonials you add (educators only) — student testimonials that may include the reviewer's name, school, and photo.",
                  why: "To display reviews on your public profile. If you add these, you confirm you have the person's permission to publish their details; you can remove them at any time.",
                },
                {
                  what: "Invite recipients (educators only) — a prospective student's email address you optionally attach to a single-use invite link.",
                  why: "To bind an invite to a specific person. Invite links expire within 7 days, and the platform does not send the invite for you.",
                },
              ]}
            />
          </Section>

          <Section id="data-collected-automatically" title="2. Information we collect automatically">
            <DataTable
              rows={[
                {
                  what: "Learning activity — the classes you enrol in, your playback progress on each lesson (resume position, total time played, whether and when you completed it, and when you last watched it), and which class announcements you have read and when.",
                  why: "To resume videos where you left off and show your progress and unread updates, and so the educator of each class can see how each of their students is progressing through their lessons and follow up where needed.",
                },
                {
                  what: "Lesson statistics — per-lesson and per-class figures (how many students completed or started each lesson, completion rates, and total watch time) derived from the learning activity above.",
                  why: "To show educators how their lessons are performing. These figures come from our own playback tracking, not from our video provider's separate delivery analytics.",
                },
                {
                  what: "Technical and log data — IP address, browser and device information, and access timestamps, recorded by our hosting and authentication providers.",
                  why: "To keep the service secure, diagnose problems, and prevent abuse.",
                },
                {
                  what: "Cookies and browser storage — an authentication session cookie and a few functional preferences.",
                  why: "See the Cookies section below.",
                },
              ]}
            />
          </Section>

          <Section id="cookies" title="3. Cookies and browser storage">
            <p>
              We use only strictly functional cookies and browser-storage items. We do not use advertising,
              analytics, or cross-site tracking cookies.
            </p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong className="text-foreground">Authentication cookies</strong>{" "}— set by our authentication
                provider to keep you signed in. Without them you cannot log in.
              </li>
              <li>
                <strong className="text-foreground">Theme preference</strong>{" "}— stored in your browser to remember
                light/dark mode.
              </li>
              <li>
                <strong className="text-foreground">Interface flags</strong>{" "}— a session-only flag so the homepage
                intro animation plays once per visit, and (educators only) a flag that remembers you dismissed a
                tip in the profile builder.
              </li>
              <li>
                <strong className="text-foreground">Maintenance preview</strong>{" "}— only if you open a special preview
                link we give you during maintenance, a cookie (lasting up to 12 hours) lets you view the site.
              </li>
            </ul>
          </Section>

          <Section id="how-we-use" title="4. How we use your data">
            <ul className="list-disc pl-5 space-y-1.5">
              <li>Provide, maintain, and secure the platform and your account.</li>
              <li>Authenticate you and keep you signed in.</li>
              <li>Review and approve educator applications.</li>
              <li>Track and resume your learning progress, and show it to the educators of your classes.</li>
              <li>
                Let the educators of your classes support you — including contacting you on WhatsApp about their
                lessons, if you have given a WhatsApp number.
              </li>
              <li>
                Let educators find you by name and invite you to their classes (you choose whether to join).
              </li>
              <li>Operate the marketplace, forums, announcements, and moderation tools.</li>
              <li>Communicate with you about your account, including email verification and password resets.</li>
              <li>Detect, prevent, and respond to fraud, abuse, and security issues.</li>
            </ul>
            <p>
              We do not send marketing emails, we do not sell your data, and we do not use it for advertising or
              build advertising profiles.
            </p>
          </Section>

          <Section id="who-can-see" title="5. Who can see your information">
            <p>
              Access is enforced by the platform itself, not just hidden in the interface. Here is exactly who can
              see what:
            </p>
            <DataTable
              headers={["Who", "What they can see"]}
              rows={[
                {
                  what: "Anyone, including visitors who are not signed in",
                  why: "Only approved educators' public profiles (see below) and pages that are public by design. Student information is never public.",
                },
                {
                  what: "Other students in your classes",
                  why: "Your name and profile photo — and only next to the forum posts and replies you write that they can see. They cannot see a class list, how many students are enrolled, or any of your other details (email address, WhatsApp number, school, progress).",
                },
                {
                  what: "Approved educators on VOETutor",
                  why: "They can search for you by name to invite you to one of their classes. The search shows them only your name, profile photo, and a partly hidden email address (for example al•••@g•••.com) so they can pick the right person. Joining is always your choice: the invitation appears on your dashboard, where you can accept or decline, and they see nothing else about you unless you join.",
                },
                {
                  what: "Other signed-in VOETutor users",
                  why: "Nothing about students. Educators' names and profile photos are visible to signed-in users, because educators teach publicly on the platform.",
                },
                {
                  what: "The educator of each class you are enrolled in",
                  why: "While you are enrolled: your name and profile photo; your WhatsApp number, school, school year, and target grade (if you provided them); when you joined VOETutor and that class; which parts of the class you have access to; your progress on each of their lessons (completion and completion date, time played, resume position, last watched); your activity in their class forum; which of their announcements you have read; and how many classes you are enrolled in on VOETutor in total (the number only — not which ones). They can use your WhatsApp number to contact you about their lessons. They cannot see your email address or password (unless they created your account, in which case they entered your email themselves), and they cannot see anything about classes taught by other educators.",
                },
                {
                  what: "VOETutor administrators",
                  why: "All account information, including your email address and, for educators, application details — used only to run the platform: approving educators, account support, moderation (for example removing an inappropriate photo or post), and deleting accounts. Administrators can correct your name and enrolment details at your request.",
                },
              ]}
            />
            <p>
              <strong className="text-foreground">Educator public profiles.</strong>{" "}Approved educators have a
              public profile — visible to anyone, including visitors who are not signed in, through our educator
              directory and homepage — that may display their name, photo, professional background, subjects, hourly
              rate, exam results, and any testimonials they add (which can include a reviewer&apos;s name, school, and
              photo).
            </p>
            <p>
              <strong className="text-foreground">Photos and embedded images.</strong>{" "}Profile photos you upload, and
              images you embed in forum posts or announcements, are stored at public web addresses, so anyone with the
              direct link may be able to view them. Please keep this in mind when deciding what to share.
            </p>
            <p>
              <strong className="text-foreground">WhatsApp.</strong>{" "}When an educator contacts you on WhatsApp, the
              message is sent from their own WhatsApp account and is covered by WhatsApp&apos;s own privacy policy.
              VOETutor only prepares the message (for example, a reminder with a link to the lesson); it does not send
              anything to WhatsApp itself or read your WhatsApp conversations. Educators may use your contact details
              only to support your learning on VOETutor, as required by our{" "}
              <Link href="/terms">Terms of Service</Link>. If you would rather not be contacted this way, remove your
              WhatsApp number in Settings.
            </p>
          </Section>

          <Section id="sharing" title="6. Service providers we share data with">
            <p>
              We do not sell your personal data. Beyond the people described above, we share it only with the service
              providers that run the platform on our behalf, each acting as a data processor under contract:
            </p>
            <ul className="list-disc pl-5 space-y-1.5">
              <li>
                <strong className="text-foreground">Supabase</strong>{" "}— hosts our database and file storage and
                handles authentication (your account, profile, learning activity, and content), and logs technical data
                such as IP addresses and sign-in times as part of authentication.
              </li>
              <li>
                <strong className="text-foreground">Cloudflare Stream</strong>{" "}— stores, encodes, and delivers
                uploaded videos.
              </li>
              <li>
                <strong className="text-foreground">Cloudflare R2</strong>{" "}— stores the PDF notes that educators
                upload.
              </li>
              <li>
                <strong className="text-foreground">Resend</strong>{" "}— delivers account emails such as sign-up
                verification and password-reset messages.
              </li>
              <li>
                <strong className="text-foreground">Vercel</strong>{" "}— hosts and serves the application, and processes
                technical and log data.
              </li>
            </ul>
            <p>
              We may also disclose data if required by law, or to protect the rights, safety, and security of
              VOETutor and its users.
            </p>
            <p>
              <strong className="text-foreground">Payments:</strong>{" "}online paid checkout is not yet available. Where a
              class is paid for today, payment is arranged directly between you and the educator outside the platform
              (for example, by bank transfer), and access is granted through a single-use invite link — VOETutor does
              not process, receive, or store those payments or any payment-card details. When online checkout launches,
              a third-party payment provider will handle payment details and this policy will be updated before that
              feature goes live.
            </p>
          </Section>

          <Section id="retention" title="7. Data retention">
            <p>
              We keep your personal data for as long as your account is active. If you leave or are removed from a
              class, that class&apos;s educator can no longer see your profile or contact details; your progress
              records are kept with your account so they are restored if you re-join. Invite links and account setup
              links expire within 7 days.
            </p>
            <p>
              When your account is deleted (you can ask us to do this at any time), we delete your profile,
              photo, enrolment details, learning activity, and uploaded files. Forum posts and replies you wrote
              stay in their discussions so the conversation still makes sense for others, but they are shown as
              from a &ldquo;Deleted account&rdquo; with no name or photo attached (images inside those posts stay
              with them). If you want those posts removed as well, delete them before your account is deleted or
              ask us to remove them. Some records may be retained where we are legally required to, or where
              needed to resolve disputes and enforce our agreements. Server and security
              logs are retained for a limited period by our hosting and authentication providers.
            </p>
          </Section>

          <Section id="security" title="8. How we protect your data">
            <p>
              Access to your data is restricted at the database level by row-level security, so each person can only
              read and write the records their role allows — the rules in &ldquo;Who can see your information&rdquo;
              are enforced by the database, not just the interface. Sensitive lookups, such as your contact details or
              email address, go through dedicated checks that confirm the requester is the educator of your class or
              an administrator. Passwords are stored as salted hashes, traffic is encrypted in transit, uploaded videos
              and note files are served only through short-lived, access-checked links, and invite and setup links are
              single-use secrets that expire. No system is perfectly secure, but we take reasonable technical and
              organisational measures to protect your information.
            </p>
          </Section>

          <Section id="your-rights" title="9. Your rights">
            <p>
              You can view and update your name, profile photo, and enrolment details (including removing your
              WhatsApp number) directly in Settings. You also have the right to request access to, correction of, or
              deletion of your personal data — including under Hong Kong&apos;s Personal Data (Privacy) Ordinance —
              and, depending on where you live, to export it, to object to or restrict certain processing, and to
              withdraw consent. For any request, contact us using the details below and we will respond within a
              reasonable time.
            </p>
          </Section>

          <Section id="children" title="10. Children and younger students">
            <p>
              VOETutor serves IB students, some of whom are under 18. We collect only the data needed to provide the
              service, and a student&apos;s contact and enrolment details are visible only to the educators of their
              classes and to administrators. If you are below the age of digital consent in your country, please use
              VOETutor with the involvement of a parent or guardian — including when an educator creates your account.
              A parent or guardian may contact us to review, correct, or delete a child&apos;s data. If you believe a
              child has provided us data without appropriate consent, contact us and we will remove it.
            </p>
          </Section>

          <Section id="international" title="11. International data transfers">
            <p>
              Our service providers may process and store data in countries other than your own. Where data is
              transferred internationally, we rely on those providers&apos; safeguards to keep it protected to the
              standard described in this policy.
            </p>
          </Section>

          <Section id="changes" title="12. Changes to this policy">
            <p>
              We may update this policy as the platform evolves — for example, when paid checkout launches. We will
              revise the &ldquo;Last updated&rdquo; date above and, for material changes, take reasonable steps to
              notify you.
            </p>
          </Section>

          <Section id="contact" title="13. Contact us">
            <p>
              Questions about this policy or your data? Email{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
            </p>
          </Section>
        </div>

        <div className="mt-12 border-t border-border pt-6">
          <Link href="/" className="text-sm text-primary font-medium hover:underline">
            ← Back to home
          </Link>
        </div>
      </article>

      <Footer />
    </main>
  );
}
