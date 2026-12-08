import { probe } from "@/lib/acadex-probe";

export const dynamic = "force-dynamic";

export function GET() {
  return probe();
}
