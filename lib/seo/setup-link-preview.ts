import { SITE_NAME, SITE_URL } from "@/lib/config/site";

const TITLE = `Set up your ${SITE_NAME} account`;
const DESCRIPTION = "Open this link to choose your password and sign in.";
const HOME_URL = new URL("/", SITE_URL).href;
const IMAGE_URL = new URL("/opengraph-image.png", SITE_URL).href;

/**
 * What a chat app's preview fetcher gets for ANY /welcome/<token> link. A constant: it takes no input, so
 * it cannot say whether a token is real or repeat it. The continue link is relative, which lets a person
 * who was mistaken for a fetcher carry on without the token being written here.
 */
const DOCUMENT = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<meta name="description" content="${DESCRIPTION}">
<meta name="robots" content="noindex">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESCRIPTION}">
<meta property="og:url" content="${HOME_URL}">
<meta property="og:image" content="${IMAGE_URL}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
</head>
<body>
<h1>${TITLE}</h1>
<p><a href="?continue=1">Continue</a></p>
</body>
</html>
`;

export function setupLinkPreviewResponse(): Response {
  return new Response(DOCUMENT, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
