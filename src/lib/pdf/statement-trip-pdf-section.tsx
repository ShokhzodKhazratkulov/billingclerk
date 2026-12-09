import "server-only";

import * as React from "react";
import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import type { StatementTripRow } from "@/lib/statement";

const styles = StyleSheet.create({
  section: { paddingVertical: 14 },
  title: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    marginBottom: 6,
  },
  card: {
    borderWidth: 1,
    borderColor: "#d4d4d4",
    borderRadius: 4,
    padding: 9,
    marginBottom: 7,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#e5e7eb",
    paddingBottom: 5,
    marginBottom: 5,
  },
  name: { fontSize: 10, fontFamily: "Helvetica-Bold" },
  muted: { fontSize: 7, color: "#6b7280", marginTop: 2 },
  body: { flexDirection: "row" },
  facts: { width: "45%", paddingRight: 8 },
  loads: { width: "55%" },
  fact: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 1.5 },
  label: { fontSize: 7.5, color: "#6b7280" },
  value: { fontSize: 8, fontFamily: "Helvetica-Bold", textAlign: "right" },
  basis: { fontSize: 7.5, textAlign: "right", maxWidth: 120 },
  loadGrid: { flexDirection: "row", flexWrap: "wrap" },
  load: { width: "50%", fontSize: 7.5, paddingBottom: 2, paddingRight: 3 },
  loadNumber: { fontFamily: "Helvetica-Bold" },
});

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

export function StatementTripPdfSection({ rows }: { rows: StatementTripRow[] }) {
  if (rows.length === 0) return null;
  return (
    <View style={styles.section}>
      <Text style={styles.title}>Trips</Text>
      {rows.map((trip) => (
        <View key={trip.tripId} style={styles.card} wrap={false}>
          <View style={styles.header}>
            <View>
              <Text style={styles.name}>
                Trip {trip.tripNumber} · {formatDateUTC(trip.completedAt)}
              </Text>
              <Text style={styles.muted}>
                {[
                  plural(trip.loads.length, "load"),
                  plural(trip.brokerCount, "broker"),
                  plural(trip.pickupCount, "pickup"),
                  plural(trip.deliveryCount, "delivery"),
                ].join(" · ")}
              </Text>
            </View>
            <Text style={styles.muted}>Frozen pay record</Text>
          </View>
          <View style={styles.body}>
            <View style={styles.facts}>
              <View style={styles.fact}>
                <Text style={styles.label}>Trip gross</Text>
                <Text style={styles.value}>{formatUSD(trip.grossCents)}</Text>
              </View>
              <View style={styles.fact}>
                <Text style={styles.label}>Pay basis</Text>
                <Text style={styles.basis}>{trip.payBasisLabel}</Text>
              </View>
              <View style={styles.fact}>
                <Text style={styles.label}>Driver earning</Text>
                <Text style={styles.value}>{formatUSD(trip.driverEarningCents)}</Text>
              </View>
            </View>
            <View style={styles.loads}>
              <Text style={[styles.label, { marginBottom: 3 }]}>Loads</Text>
              <View style={styles.loadGrid}>
                {trip.loads.map((load) => (
                  <Text key={load.loadId} style={styles.load}>
                    <Text style={styles.loadNumber}>{load.loadNumber ?? load.loadId}</Text>
                    {" · "}{load.customerName}
                  </Text>
                ))}
              </View>
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}
