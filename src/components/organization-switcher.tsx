"use client";

import { Buildings, Check } from "@/components/kit/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/kit/dropdown-menu";
import { Button } from "@/components/kit/button";
import {
  useOrganizations,
  useSwitchOrganization,
} from "@/lib/hooks/use-organizations";

export function OrganizationSwitcher() {
  const organizations = useOrganizations();
  const switchOrganization = useSwitchOrganization();
  const rows = organizations.data?.organizations ?? [];
  if (rows.length < 2) return null;
  const active = rows.find(
    (organization) => organization.id === organizations.data?.activeOrgId
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="max-w-52 gap-2"
          aria-label={`Switch company${active ? `, currently ${active.name}` : ""}`}
        >
          <Buildings aria-hidden="true" />
          <span className="hidden truncate sm:inline">
            {active?.name ?? "Company"}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Companies</DropdownMenuLabel>
        {rows.map((organization) => (
          <DropdownMenuItem
            key={organization.id}
            disabled={
              switchOrganization.isPending ||
              organization.id === organizations.data?.activeOrgId
            }
            onSelect={() => switchOrganization.mutate(organization.id)}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{organization.name}</span>
              <span className="block text-xs capitalize text-muted-foreground">
                {organization.role}
              </span>
            </span>
            {organization.id === organizations.data?.activeOrgId && (
              <Check aria-label="Active company" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
