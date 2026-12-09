import Link from "next/link";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { PublicContact, PublicInformationPage, publicInformationMetadata } from "@/components/public-information";

export const metadata = publicInformationMetadata("Terms of service", "/terms");

export default function TermsPage() {
  return (
    <PublicInformationPage title="Terms of service" legal>
      <h2>The service</h2>
      <p>{HAULSPAN_IDENTITY.distributor} provides {HAULSPAN_IDENTITY.masterBrand} to help businesses manage car-haul operations, documents, correspondence, billing, and settlements. These terms describe use of the web platform. Any separate agreement with your organization governs the matters it specifically addresses.</p>
      <h2>Accounts and organization authority</h2>
      <p>Use an account you are authorized to access. Your organization controls membership, roles, and workspace permissions. Keep account access secure, provide accurate information, and promptly report suspected unauthorized use.</p>
      <p>Only connect mailboxes or third-party services that you are authorized to use for your organization. Review the permissions shown by those services before granting access.</p>
      <h2>Your information and instructions</h2>
      <p>You and your organization retain your rights in the information submitted to the service. You authorize {HAULSPAN_IDENTITY.distributor} and its service providers to process that information as needed to provide the features you use, subject to the privacy policy and your organization&#x27;s agreement.</p>
      <p>You are responsible for having the authority to upload documents, contact recipients, record inspections, and carry out the actions you instruct the service to perform. Do not use the service for unlawful activity, unauthorized access, spam, or infringement of others&#x27; rights.</p>
      <h2>Integrations and automation</h2>
      <p>Third-party integrations depend on the relevant provider&#x27;s availability and authorization. You can disable supported connections through the application or the provider&#x27;s account controls.</p>
      <p>Review automated email settings before enabling them. Enabled workflows may act on the organization&#x27;s instructions without a separate prompt for each action. Disconnecting a service can interrupt the workflows that depend on it.</p>
      <h2>Review operational and financial information</h2>
      <p>AI-assisted extraction, classification, calculations, and suggestions can contain errors. Review source documents and prepared records before sending correspondence, approving payments, finalizing settlements, or making other consequential decisions. {HAULSPAN_IDENTITY.masterBrand} does not replace your organization&#x27;s professional, accounting, legal, or operational judgment.</p>
      <h2>Availability and fees</h2>
      <p>Features may change, and maintenance or third-party failures can affect availability. Any fees, service commitments, renewal terms, or cancellation charges must be established in the applicable subscription terms or a separate agreement with your organization; this document does not create a new charge.</p>
      <h2>Access ending</h2>
      <p>Your organization may remove your access. {HAULSPAN_IDENTITY.distributor} may restrict access when needed to address misuse, security incidents, or legal requirements. The privacy policy explains how to request information or deletion and why some records may need to remain after access ends.</p>
      <h2>Privacy and contact</h2>
      <p>Read the <Link href="/privacy">privacy policy</Link> for information about data handling and connected Google services.</p>
      <p>Questions about {HAULSPAN_IDENTITY.masterBrand}: <PublicContact />.</p>
    </PublicInformationPage>
  );
}
