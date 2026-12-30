interface LinkPreviewBot {
  /** Product token, as a robots.txt `User-agent` line names it. */
  robotsAgent: string;
  /** How the fetcher shows up in a `User-Agent` request header. */
  userAgent: RegExp;
}

/**
 * The link-preview fetchers of the chat and social apps our links are shared in. The ONE list: robots.txt
 * lets these reach the shareable links, and /welcome/[token] answers them with a fixed preview document.
 *
 * Only tokens that a fetcher sends and a person's browser does not belong here. WhatsApp's fetcher sends
 * `WhatsApp/2.x.x.x A|I|N` as the whole header, so it is matched at the start only; an in-app browser that
 * appends its app name to a normal browser string must not match. iMessage is covered by
 * `facebookexternalhit`, and Signal by `WhatsApp/`.
 */
const LINK_PREVIEW_BOTS: readonly LinkPreviewBot[] = [
  { robotsAgent: "WhatsApp", userAgent: /^WhatsApp\//i },
  { robotsAgent: "facebookexternalhit", userAgent: /facebookexternalhit/i },
  { robotsAgent: "Facebot", userAgent: /Facebot/i },
  { robotsAgent: "Twitterbot", userAgent: /Twitterbot/i },
  { robotsAgent: "TelegramBot", userAgent: /TelegramBot/i },
  { robotsAgent: "Slackbot", userAgent: /Slackbot/i },
  { robotsAgent: "Discordbot", userAgent: /Discordbot/i },
  { robotsAgent: "LinkedInBot", userAgent: /LinkedInBot/i },
  { robotsAgent: "SkypeUriPreview", userAgent: /SkypeUriPreview/i },
];

export const LINK_PREVIEW_ROBOTS_AGENTS: string[] = LINK_PREVIEW_BOTS.map((bot) => bot.robotsAgent);

export function isLinkPreviewBot(userAgent: string | null): boolean {
  return userAgent !== null && LINK_PREVIEW_BOTS.some((bot) => bot.userAgent.test(userAgent));
}
