/**
 * How a giveaway winner's name appears publicly: first name + last
 * initial ("Juan D."), so entrants recognise themselves without their full
 * name being published. Done server-side so the full name never reaches a
 * visitor's browser. A single-word name is shown as typed.
 */
export function publicWinnerName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'Winner'
  const first = capitalize(parts[0])
  if (parts.length === 1) return first
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase()
  return `${first} ${lastInitial}.`
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
}
