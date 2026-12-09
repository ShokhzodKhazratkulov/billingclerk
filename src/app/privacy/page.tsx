import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { PublicContact, PublicInformationPage, publicInformationMetadata } from "@/components/public-information";

export const metadata = publicInformationMetadata("Privacy policy", "/privacy");

export default function PrivacyPage() {
  return (
    <PublicInformationPage title="Privacy policy" legal>
      <h2>Who operates the service</h2>
      <p>{HAULSPAN_IDENTITY.distributor} provides {HAULSPAN_IDENTITY.masterBrand} for car-haul operations. This policy describes information processed through the web platform and its connected services. Your organization manages its workspace, users, and access permissions.</p>
      <h2>Information we process</h2>
      <ul>
        <li>Account information, such as your name, email address, Google account identifier, profile information made available during sign-in, organization membership, and assigned role.</li>
        <li>Operational information entered or uploaded by users, including customer and business contacts, loads, vehicle identifiers, pickup and delivery details, inspection records, photos, signatures, documents, invoices, and settlement records.</li>
        <li>Information from integrations your organization enables, including connected Gmail accounts, message headers and content, attachments, labels, and related operational records.</li>
        <li>Technical and activity information needed to operate the service, such as session information, request and error records, security events, and audit history.</li>
      </ul>
      <h2>How we use information</h2>
      <p>We use information to authenticate users, apply workspace permissions, provide transportation and document workflows, maintain financial and operational records, support users, investigate errors or misuse, and maintain the service.</p>
      <p>Automated classification and AI-assisted processing can analyze emails and documents to identify business information and prepare suggested records. Users should review extracted information before relying on it for consequential operational or financial decisions.</p>
      <h2>Google sign-in and Gmail</h2>
      <p>Google sign-in supplies account identity information. Connecting Gmail is a separate, optional authorization for the mailbox selected by the user.</p>
      <p>For Gmail features, the service requests identity and email access and the Gmail <code>gmail.modify</code> permission. This permits reading messages and attachments, composing and sending messages, and changing labels and message state. {HAULSPAN_IDENTITY.masterBrand} uses these capabilities for the email and document workflows enabled by authorized users, including approved automated correspondence.</p>
      <p>We follow the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements. Google user data is used to provide or improve the user-facing features described here. It is not sold or used for advertising, creditworthiness decisions, or training generalized AI models. Human access is limited to user-authorized assistance, security investigations, legal requirements, or other uses permitted by that policy.</p>
      <h2>Who can receive information</h2>
      <p>Information is available to members of your organization according to their permissions and, where relevant, mailbox access settings. Information can also be shared with recipients you or your organization authorize, including through enabled email workflows and integrations.</p>
      <p>We use service providers for application hosting, database and file storage, email delivery, monitoring, and AI-assisted processing. These providers process the information needed for the features they support. Email text and attachments used in AI-assisted features may be sent to the configured processing providers. We may also disclose information when required by law or when necessary to address fraud, abuse, or security incidents.</p>
      <h2>Security</h2>
      <p>The service uses access controls, encrypted network connections, and encrypted storage of Gmail authorization tokens. Organization and mailbox permissions govern application access. No service can guarantee that every security incident will be prevented.</p>
      <h2>Retention, disconnection, and deletion</h2>
      <p>We retain information as needed to provide the service and support organizational records, security, legal obligations, and dispute handling. Retention can differ by record type and the organization&#x27;s requirements.</p>
      <p>Authorized users can disconnect a Gmail mailbox in {HAULSPAN_IDENTITY.masterBrand}. The application removes its locally stored Gmail credentials and stops using that connection. You can also revoke {HAULSPAN_IDENTITY.masterBrand}&#x27;s access through your Google Account settings. Disconnecting Gmail does not automatically delete business records or attachments already imported into the organization&#x27;s workspace.</p>
      <p>For access, correction, export, or deletion requests, contact your organization administrator or the support address below. We will verify the request and explain what can be provided or removed, including any records that must be retained. A deletion request and its handling should account for information belonging to the organization and other users.</p>
      <h2>Service location and changes</h2>
      <p>The service and its providers may process information in countries other than your own. We may update this policy when the service or its data practices change. If Google data will be used for a new purpose, we will provide the required notice and obtain any required consent before that use.</p>
      <h2>Contact</h2>
      <p>Contact {HAULSPAN_IDENTITY.distributor} about {HAULSPAN_IDENTITY.masterBrand} privacy or Google consent at <PublicContact />.</p>
    </PublicInformationPage>
  );
}
