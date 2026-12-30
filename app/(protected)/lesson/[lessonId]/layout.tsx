/** Outer column only: the page renders the header itself, since a layout can't read `?from=`. */
export default function LessonLayout({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col xl:h-dvh bg-background">{children}</div>;
}
