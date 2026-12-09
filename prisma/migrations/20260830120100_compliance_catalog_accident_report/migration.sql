-- SAF-6: strictly widen the compliance catalog with the internal Org filing
-- used by the accident police-report route. No existing triple is narrowed.
BEGIN;

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = CURRENT_USER AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'AccidentReport catalog migration requires a BYPASSRLS migration role'
      USING ERRCODE = '42501';
  END IF;
END
$preflight$;

ALTER TABLE public."ComplianceDoc"
  DROP CONSTRAINT "ComplianceDoc_catalog_check";

ALTER TABLE public."ComplianceDoc"
  ADD CONSTRAINT "ComplianceDoc_catalog_check"
  CHECK (
    ("subjectType", "category", "docClass") IN (
      ('Driver',  'CDL',                           'Document'),
      ('Driver',  'MedicalCard',                   'Document'),
      ('Driver',  'NRCME',                         'Filing'),
      ('Driver',  'DrugTestPreEmployment',         'Filing'),
      ('Driver',  'MVR',                           'Document'),
      ('Driver',  'ClearinghouseQuery',            'Document'),
      ('Driver',  'PSP',                           'Document'),
      ('Driver',  'Insurance',                     'Document'),
      ('Driver',  'Immigration',                   'Document'),
      ('Driver',  'Other',                         'Filing'),
      ('Driver',  'EmploymentApplication',         'Agreement'),
      ('Driver',  'HosAgreement',                  'Agreement'),
      ('Driver',  'MvrConsent',                    'Agreement'),
      ('Driver',  'ClearinghouseConsent',          'Agreement'),
      ('Driver',  'PspConsent',                    'Agreement'),
      ('Driver',  'CertificationOfViolations',     'Agreement'),
      ('Driver',  'DirectDeposit',                 'Agreement'),
      ('Driver',  'W9',                            'Agreement'),
      ('Driver',  'IcAgreement',                   'Agreement'),
      ('Driver',  'DrugAlcoholPolicyAck',          'Agreement'),
      ('Driver',  'DamageChargebackAuthorization', 'Agreement'),
      ('Org',     'UCR',                           'Document'),
      ('Org',     'HVUT2290',                      'Document'),
      ('Org',     'MCS150',                        'Document'),
      ('Org',     'IRP',                           'Document'),
      ('Org',     'IFTALicense',                   'Document'),
      ('Org',     'InsuranceCertificate',          'Document'),
      ('Org',     'MCCertificate',                 'Filing'),
      ('Org',     'BOC3',                          'Filing'),
      ('Org',     'ArticlesOfIncorporation',       'Filing'),
      ('Org',     'AccidentReport',                'Filing'),
      ('Org',     'Other',                         'Filing'),
      ('Org',     'W9',                            'Agreement'),
      ('Truck',   'Registration',                  'Document'),
      ('Truck',   'AnnualInspection',              'Document'),
      ('Truck',   'Insurance',                     'Document'),
      ('Truck',   'IrpCabCard',                    'Document'),
      ('Truck',   'IftaDecal',                     'Document'),
      ('Truck',   'Form2290',                      'Document'),
      ('Truck',   'Lease',                         'Filing'),
      ('Truck',   'Title',                         'Filing'),
      ('Truck',   'Other',                         'Filing'),
      ('Trailer', 'Registration',                  'Document'),
      ('Trailer', 'AnnualInspection',              'Document'),
      ('Trailer', 'Insurance',                     'Document'),
      ('Trailer', 'Lease',                         'Filing'),
      ('Trailer', 'Title',                         'Filing'),
      ('Trailer', 'Other',                         'Filing')
    )
  );

COMMIT;
