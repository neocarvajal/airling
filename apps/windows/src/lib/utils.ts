/**
 * Lightweight class-name combiner compatible with shadcn/Velora UI components.
 * Works immediately without extra runtime packages; can be swapped to
 * `clsx` + `tailwind-merge` once Tailwind CSS is installed.
 */
export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(" ")
}
