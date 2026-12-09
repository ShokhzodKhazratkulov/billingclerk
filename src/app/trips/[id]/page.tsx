import { requireOfficePage } from "@/lib/require-office-page";
import { AppShell } from "@/components/kit/app-shell";
import { TripCommandBoard } from "@/components/trips/trip-command-board";

export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOfficePage();
  const { id } = await params;
  return (
    <AppShell>
      <TripCommandBoard initialTripId={id} />
    </AppShell>
  );
}
