import { buttonClass } from './Button'
import { Icon } from './icons'

// «Escribir a Faro por WhatsApp» (closing of phase 1): wherever a screen says «avisa a Faro», a
// button opens a chat with Faro's support. The number comes from the cloud (the register gets it
// through its PC, the panel asks the cloud), never from the code: without one, the screen keeps
// saying «avisa a Faro» and there is no button.

/** wa.me's form: country code and number, digits only. Anything else is not linked. */
const DIGITS = /^[1-9]\d{7,14}$/

/** What the chat starts with: nothing about the restaurant or the person (they add it). */
export const SUPPORT_MESSAGE = 'Hola, necesito ayuda con Faro.'

/** The chat's address, or null if the number is missing or not a number. */
export function supportUrl(whatsapp: string | null | undefined): string | null {
  if (!whatsapp || !DIGITS.test(whatsapp)) return null
  return `https://wa.me/${whatsapp}?text=${encodeURIComponent(SUPPORT_MESSAGE)}`
}

export const SUPPORT_LABEL = 'Escribir a Faro por WhatsApp'

/** Whether a message asks to tell Faro («avisa a Faro», «avísale a Faro»): it gets the button. */
export const asksForFaro = (text: string | null | undefined) =>
  text ? /av[ií]sa(le)? a Faro/i.test(text) : false

/** The button, or nothing while Faro has not set its number. */
export function SupportLink({
  whatsapp,
  className = '',
}: {
  whatsapp: string | null | undefined
  className?: string
}) {
  const url = supportUrl(whatsapp)
  if (!url) return null
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={`${buttonClass('secondary')} self-start no-underline ${className}`}
    >
      <Icon name="chat" />
      {SUPPORT_LABEL}
    </a>
  )
}
