import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { PUBLIC_INFORMATION } from "@/brand/public-information";
import { HaulspanMark } from "@/components/brand/haulspan-mark";
import styles from "./public-information.module.css";

export function publicInformationMetadata(title: string, path: string): Metadata {
  return {
    title: `${title} · ${HAULSPAN_IDENTITY.masterBrand}`,
    description: `${HAULSPAN_IDENTITY.masterBrand}, ${HAULSPAN_IDENTITY.endorsement}. ${HAULSPAN_IDENTITY.tagline}`,
    alternates: { canonical: new URL(path, PUBLIC_INFORMATION.origin).href },
  };
}

export function PublicInformationLinks() {
  return (
    <nav aria-label="Product information" className="flex flex-wrap justify-center gap-x-6 gap-y-3 text-sm">
      {PUBLIC_INFORMATION.links.map(({ href, label }) => (
        <Link key={href} href={href} className="underline underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function PublicContact() {
  return <a href={`mailto:${PUBLIC_INFORMATION.supportEmail}`}>{PUBLIC_INFORMATION.supportEmail}</a>;
}

export function PublicInformationPage({ title, children, legal = false }: {
  title: string;
  children: ReactNode;
  legal?: boolean;
}) {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <a href="#public-content" className="sr-only focus:not-sr-only focus:block focus:p-4">Skip to content</a>
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-6 px-6 py-8">
        <Link href="/about" aria-label={`${HAULSPAN_IDENTITY.masterBrand} home`}>
          <HaulspanMark height={24} priority />
        </Link>
        <Link href="/login" className="rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
          Sign in
        </Link>
      </header>
      <main id="public-content" tabIndex={-1} className="mx-auto w-full max-w-5xl px-6 pb-16 pt-8 sm:pt-16">
        <p className="mb-4 text-sm font-semibold text-muted-foreground">{HAULSPAN_IDENTITY.masterBrand} · {HAULSPAN_IDENTITY.descriptor}</p>
        <h1 className="max-w-3xl text-4xl font-bold leading-tight tracking-tight [font-family:var(--font-haulspan-display)] sm:text-5xl">{title}</h1>
        {legal && <p className="mt-5 text-sm text-muted-foreground">Effective <time dateTime={PUBLIC_INFORMATION.effectiveDate}>{PUBLIC_INFORMATION.effectiveDateLabel}</time></p>}
        <article className={styles.article}>{children}</article>
      </main>
      <footer className="bg-surface-sunken px-6 py-10 text-foreground">
        <PublicInformationLinks />
        <p className="mt-6 text-center text-sm text-muted-foreground">{HAULSPAN_IDENTITY.masterBrand} {HAULSPAN_IDENTITY.endorsement} · {HAULSPAN_IDENTITY.distributor}</p>
      </footer>
    </div>
  );
}
