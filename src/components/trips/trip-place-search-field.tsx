"use client";

import * as React from "react";
import { AutoComplete, Spin } from "antd";
import { MapPin, WarningCircle } from "@/components/kit/icons";
import {
  useRetrieveTripLocation,
  useTripLocationSuggestions,
} from "@/lib/hooks/use-trip-location-search";
import {
  tripLocationSuggestionLabel,
  type TripLocationSelection,
  type TripLocationSuggestion,
} from "@/lib/trips/location-search-contract";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

function newSessionToken(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Is this combobox callback a SELECTION being committed rather than typing?
 *
 * rc-select's combobox mode fires `onChange` with the chosen OPTION VALUE —
 * here the opaque Mapbox id — immediately before `onSelect` (`onInternalSelect`
 * calls `triggerChange` then `triggerSelect`). Feeding that id back through the
 * edit path made it the live search query while the retrieve was still in
 * flight, so every selection spent one guaranteed-400 suggest request: address
 * ids are `urn:mbxadr:<base64url>` strings far past the 256-character query
 * bound. A committed option value is never a new search term.
 */
export function isSuggestionCommit(
  next: string,
  suggestions: readonly Pick<TripLocationSuggestion, "mapboxId">[]
): boolean {
  return suggestions.some((suggestion) => suggestion.mapboxId === next);
}

export function TripPlaceSearchField({
  id,
  label,
  value,
  onChange,
  required = false,
  showRequiredError = false,
  issueMessage = null,
}: {
  id: string;
  label: string;
  value: TripLocationSelection | null;
  onChange: (value: TripLocationSelection | null) => void;
  required?: boolean;
  showRequiredError?: boolean;
  /** Owner-form refusal (e.g. a temporary-storage place) rendered as a real
   * field error, so a rejected submit is never invisible on this field. */
  issueMessage?: string | null;
}) {
  const [queryIntent, setQueryIntent] = React.useState<string | undefined>();
  const query = queryIntent ?? value?.address ?? value?.name ?? "";
  const deferredQuery = React.useDeferredValue(query);
  const [sessionToken, setSessionToken] = React.useState(newSessionToken);
  const [selectedAttribution, setSelectedAttribution] = React.useState<string | null>(null);
  const suggestions = useTripLocationSuggestions(
    deferredQuery,
    sessionToken,
    value == null
  );
  const retrieve = useRetrieveTripLocation();

  const suggestionRows = suggestions.data?.suggestions ?? [];
  const options = suggestionRows.map((suggestion) => {
    const accessibleName = tripLocationSuggestionLabel(suggestion);
    return {
      value: suggestion.mapboxId,
      // The option's accessible name is the PLACE, never the Mapbox id that
      // happens to be the option value.
      "aria-label": accessibleName,
      title: accessibleName,
      label: (
        <div className="py-1">
          <p className="truncate text-sm font-semibold text-foreground">{suggestion.name}</p>
          <p className="truncate text-xs text-muted-foreground">{suggestion.description}</p>
        </div>
      ),
    };
  });

  const edit = (next: string) => {
    if (isSuggestionCommit(next, suggestionRows)) return;
    if (retrieve.error) retrieve.reset();
    if (value) {
      onChange(null);
      setSelectedAttribution(null);
      setSessionToken(newSessionToken());
    }
    setQueryIntent(next);
  };

  const select = (mapboxId: string) => {
    retrieve.mutate({ mapboxId, sessionToken }, {
      onSuccess: ({ location, attribution }) => {
        onChange(location);
        setSelectedAttribution(attribution);
        setQueryIntent(location.address ?? location.name);
        setSessionToken(newSessionToken());
      },
    });
  };

  const suggestionError = query.trim() === deferredQuery.trim() ? suggestions.error : null;
  const queryError = retrieve.error ?? suggestionError;
  const errorMessage = queryError?.message ?? issueMessage ?? (
    required && showRequiredError && !value ? `${label} is required.` : null
  );
  const descriptionId = `${id}-${errorMessage ? "error" : value ? "selection" : "help"}`;
  return (
    <div className="min-w-0">
      <label id={`${id}-label`} htmlFor={id} className="text-xs font-bold text-foreground">
        {label}
      </label>
      <AutoComplete
        id={id}
        className="mt-1 w-full"
        size="large"
        value={query}
        options={options}
        /**
         * Combobox semantics, not decoration. In rc-select's VIRTUAL mode the
         * visible rows carry no `role="option"` at all; the only options are
         * three hidden divs whose text content is the option value — here the
         * raw base64 Mapbox id. Turning virtualization off makes each visible
         * suggestion row the option itself. The list is a Mapbox Search Box
         * page (<= 10 rows), so there is nothing to virtualize.
         */
        virtual={false}
        filterOption={false}
        onSearch={edit}
        onChange={edit}
        onSelect={select}
        placeholder="Search auction, dealer, city, or address…"
        aria-labelledby={`${id}-label`}
        aria-required={required}
        aria-invalid={Boolean(errorMessage)}
        aria-describedby={descriptionId}
        popupRender={(menu) => (
          <div>
            {menu}
            <MapboxServiceDisclosure
              service="Search"
              providerAttribution={suggestions.data?.attribution}
              className="border-t px-3 py-2"
            />
          </div>
        )}
        disabled={retrieve.isPending}
        notFoundContent={
          suggestions.isFetching
            ? <span className="inline-flex items-center gap-2"><Spin size="small" /> Searching Mapbox…</span>
            : deferredQuery.trim().length >= 2
              ? "No matching place"
              : null
        }
        suffixIcon={
          retrieve.isPending
            ? <Spin size="small" />
            : <MapPin className={value ? "text-success" : "text-muted-foreground"} />
        }
      />
      {errorMessage ? (
        <p id={`${id}-error`} role="alert" className="mt-1.5 flex items-start gap-1.5 text-xs text-error">
          <WarningCircle className="mt-0.5 size-3.5 shrink-0" />
          {errorMessage}
        </p>
      ) : value ? (
        <p
          id={`${id}-selection`}
          className={`mt-1.5 text-xs ${value.storage === "permanent" ? "text-success" : "text-warning"}`}
        >
          {value.storage === "permanent"
            ? `Street address verified for routing and load creation · ${value.latitude.toFixed(4)}, ${value.longitude.toFixed(4)}`
            : "Planning only—choose a full street address to create a load."}
        </p>
      ) : (
        <p id={`${id}-help`} className="mt-1.5 text-xs text-muted-foreground">
          Select a result so route miles are measured, not guessed.
        </p>
      )}
      <MapboxServiceDisclosure
        service="Search"
        providerAttribution={selectedAttribution}
        className="mt-1"
      />
    </div>
  );
}
