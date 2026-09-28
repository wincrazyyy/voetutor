/**
 * A wa.me deep link for a stored phone number, or null when it can't be one — wa.me needs the full
 * international number as digits only, so anything shorter than 8 digits is treated as unusable.
 * `text` pre-fills the message (the sender still reviews and taps Send in WhatsApp).
 */
export function whatsappHref(number: string | null | undefined, text?: string): string | null {
  const digits = (number ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  return text ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : `https://wa.me/${digits}`;
}
