import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { TripCommandBoard } from "@/components/trips/trip-command-board";

export default async function TripsPage() {
  await requireOfficePage();
  return (
    <AppShell>
      <TripCommandBoard />
    </AppShell>
  );
}
