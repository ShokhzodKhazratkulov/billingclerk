import Link from "next/link";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { PublicContact, PublicInformationPage, publicInformationMetadata } from "@/components/public-information";

export const metadata = publicInformationMetadata("About", "/about");

export default function AboutPage() {
  return (
    <PublicInformationPage title={HAULSPAN_IDENTITY.tagline}>
      <p>{HAULSPAN_IDENTITY.masterBrand}, by {HAULSPAN_IDENTITY.distributor}, helps car-haul businesses manage dispatch, vehicle movements, inspection records, documents, invoices, and driver settlements.</p>
      <p>Teams use organization accounts and assigned roles to work with the information their organization authorizes them to access.</p>
      <h2>Connect your work</h2>
      <p>An optional Gmail connection lets authorized team members work with business emails and attachments, organize messages, and send correspondence through the connected mailbox. Gmail access is requested separately when a mailbox is connected. Email and document processing can use automated classification and AI-assisted extraction to help prepare operational records for review.</p>
      <h2>Start with your team</h2>
      <p><Link href="/login">Sign in to {HAULSPAN_IDENTITY.masterBrand}</Link> using the account invited by your organization.</p>
      <p>Questions about account access or Google consent: <PublicContact />.</p>
    </PublicInformationPage>
  );
}
