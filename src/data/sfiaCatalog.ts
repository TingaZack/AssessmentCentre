// src/data/sfiaCatalog.ts

export type SfiaLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type LogAlignmentFramework = "qcto" | "sfia" | "general";
export type SfiaExecutionAutonomy = "Supervised" | "Independent";
export type SfiaTaskComplexity = "Routine" | "Varied";

export interface SfiaSkillSelection {
  code: string;
  name: string;
  category: string;
  level: SfiaLevel;
}

export interface SfiaAlignmentPayload {
  frameworkVersion: "SFIA 9";
  skills: SfiaSkillSelection[];
  autonomyLevel?: 1 | 2 | 3 | 4 | 5 | null;
  // Collective X / StepUp 2 WIL Audit Fields (Sections A3.7, A3.10, A3.5.1)
  executionAutonomy?: SfiaExecutionAutonomy;
  taskComplexity?: SfiaTaskComplexity;
  toolsUsed?: string;
  deliverableProduced?: string;
  isConfidentialEvidence?: boolean;
  confidentialReferenceNote?: string;
}

export interface SfiaSkillDefinition {
  code: string;
  name: string;
  category: string;
  isCoreDigital: boolean;
  validLevels: SfiaLevel[];
  summary: string;
  levelDescriptors: Partial<Record<SfiaLevel, string>>;
}

export const SFIA_LEVEL_META: Record<
  SfiaLevel,
  { short: string; label: string; autonomyHint: string }
> = {
  1: {
    short: "L1",
    label: "Follow",
    autonomyHint: "Works under close direction; uses little discretion.",
  },
  2: {
    short: "L2",
    label: "Assist",
    autonomyHint:
      "Works under routine direction; uses limited discretion in resolving issues.",
  },
  3: {
    short: "L3",
    label: "Apply",
    autonomyHint:
      "Works under general direction; exercises discretion in identifying and resolving complex issues.",
  },
  4: {
    short: "L4",
    label: "Enable",
    autonomyHint:
      "Works under general direction within a clear framework of accountability.",
  },
  5: {
    short: "L5",
    label: "Ensure, advise",
    autonomyHint:
      "Works under broad direction; full accountability for own technical work or project.",
  },
  6: {
    short: "L6",
    label: "Initiate, influence",
    autonomyHint:
      "Has defined authority and responsibility for a significant area of work.",
  },
  7: {
    short: "L7",
    label: "Set strategy",
    autonomyHint:
      "At the highest organisational level, has authority over all aspects of a significant area.",
  },
};

export const SFIA_CATEGORIES: string[] = [
  "Delivery and operation",
  "Development and implementation",
  "Strategy and architecture",
  "Change and transformation",
  "Relationships and engagement",
  "People and skills",
];

export const SFIA_CATALOG: SfiaSkillDefinition[] = [
  // ─── DELIVERY AND OPERATION (Cloud Admin & ICT Support Core) ───
  {
    code: "ITOP",
    name: "IT infrastructure / Cloud administration",
    category: "Delivery and operation",
    isCoreDigital: true,
    validLevels: [1, 2, 3, 4, 5],
    summary:
      "Provisioning, configuring, monitoring, backing up, and operating cloud (Azure) and ICT infrastructure.",
    levelDescriptors: {
      1: "Carries out routine infrastructure checks and basic setup tasks under supervision.",
      2: "Assists in configuring cloud resources, storage, virtual networks, and development environments.",
      3: "Independently provisions, configures, monitors, and maintains cloud resources, backups, and networking.",
      4: "Provides technical expertise to optimise infrastructure performance, availability, and cost.",
      5: "Plans and leads infrastructure upgrades, migrations, and resilience architectures.",
    },
  },
  {
    code: "SCTY",
    name: "Information security & IAM",
    category: "Delivery and operation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6, 7],
    summary:
      "Managing identity, RBAC access permissions, credentials, HTTPS/TLS, and security controls.",
    levelDescriptors: {
      2: "Follows secure practices, protects credentials/secrets, and assists with user access requests.",
      3: "Applies identity and access management (RBAC), authentication, input validation, and security controls.",
      4: "Provides advice on security controls, vulnerability scanning, and remediation.",
      5: "Provides authoritative advice and guidance on security strategies and risk management.",
      6: "Develops and communicates corporate information security policy and standards.",
      7: "Directs the creation and review of an enterprise-wide information security strategy.",
    },
  },
  {
    code: "USUP",
    name: "Incident management / Technical support",
    category: "Delivery and operation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5],
    summary:
      "Investigating, troubleshooting, resolving, and escalating ICT and cloud support incidents.",
    levelDescriptors: {
      2: "Logs, categorises, and resolves routine user or system support tickets following procedures.",
      3: "Investigates and diagnoses technical incidents, applies authorised fixes, and documents root causes.",
      4: "Prioritises and diagnoses complex incidents; coordinates resolution across technical teams.",
      5: "Ensures incident management processes are followed and drives continuous service improvement.",
    },
  },
  {
    code: "DEPL",
    name: "Release and deployment / Hosting",
    category: "Delivery and operation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Deploying, hosting, configuring DNS/HTTPS, and maintaining websites and cloud applications.",
    levelDescriptors: {
      2: "Assists with routine website or application deployments to hosting/preview environments.",
      3: "Packages, deploys, and verifies web/cloud releases including domains, DNS, and HTTPS.",
      4: "Automates deployment pipelines, release verification, and rollback procedures.",
      5: "Leads the assessment, planning and design of release packages across environments.",
      6: "Sets release and deployment policy and governance across the organisation.",
    },
  },
  {
    code: "CFMG",
    name: "Configuration management",
    category: "Delivery and operation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Controlling configuration items, Git repositories, change records, and environment settings.",
    levelDescriptors: {
      2: "Uses version control (Git) and records basic configuration changes following team conventions.",
      3: "Manages repositories, pull requests, environment configs, and change records reliably.",
      4: "Implements configuration management standards, branching strategies, and audit controls.",
      5: "Manages configuration processes across multiple environments and release streams.",
      6: "Sets organisational configuration and asset management policies.",
    },
  },

  // ─── DEVELOPMENT AND IMPLEMENTATION ───
  {
    code: "PROG",
    name: "Programming/software development",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Developing software, scripts, or web components to deliver value to stakeholders.",
    levelDescriptors: {
      2: "Designs, codes, verifies, tests, documents, amends and refactors simple programs/scripts.",
      3: "Designs, codes, verifies, tests, documents, amends and refactors moderately complex programs/scripts.",
      4: "Designs, codes, verifies, tests, documents, amends and refactors complex programs and services.",
      5: "Takes technical responsibility across all stages and iterations of software development.",
      6: "Develops organisational policies, standards, and guidelines for software construction.",
    },
  },
  {
    code: "SWDN",
    name: "Software design",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Architecting and designing software to meet specified requirements.",
    levelDescriptors: {
      2: "Creates and documents detailed designs for simple software applications or components.",
      3: "Undertakes complete design of moderately complex software applications or components.",
      4: "Designs complex software applications, components and modules using modelling techniques.",
      5: "Specifies and designs large or complex systems, selecting appropriate design standards.",
      6: "Leads the adoption of software design standards and architecture across the organisation.",
    },
  },
  {
    code: "TEST",
    name: "Functional testing",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [1, 2, 3, 4, 5, 6],
    summary:
      "Assessing functional requirements and verifying websites, applications, and cloud services.",
    levelDescriptors: {
      1: "Executes scripted tests under supervision and records outcomes accurately.",
      2: "Designs and executes simple test cases and scripts; reports defects clearly.",
      3: "Reviews requirements, defines test conditions, and executes automated/manual tests.",
      4: "Accepts responsibility for creation of test cases using in-depth technical analysis.",
      5: "Coordinates and manages planning of system and/or acceptance tests.",
      6: "Determines testing policy and owns supporting processes including automation frameworks.",
    },
  },
  {
    code: "DBDS",
    name: "Database & cloud storage design",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5],
    summary:
      "Specifying, configuring, and maintaining databases and cloud storage mechanisms.",
    levelDescriptors: {
      2: "Assists in creating simple database tables, schemas, or cloud storage containers.",
      3: "Translates logical data models into physical database/storage designs and queries.",
      4: "Develops specialist database/storage designs balancing performance, security, and integrity.",
      5: "Sets standards for database design, indexing, partitioning, and data migration strategies.",
    },
  },
  {
    code: "HCEV",
    name: "User experience evaluation",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Validating systems, products or services against user experience goals and accessibility.",
    levelDescriptors: {
      2: "Assists in conducting usability evaluations and recording user feedback.",
      3: "Evaluates usability and accessibility of prototypes and live interfaces against UX guidelines.",
      4: "Plans and performs UX evaluations to verify designs meet accessibility and user goals.",
      5: "Manages user experience evaluation activities and advises on usability improvements.",
      6: "Leads organisational UX evaluation strategy and accessibility compliance.",
    },
  },
  {
    code: "UNAN",
    name: "User experience design",
    category: "Development and implementation",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Producing wireframes, design concepts, and prototypes for digital products.",
    levelDescriptors: {
      2: "Produces simple wireframes, mockups, and UI assets following an existing design system.",
      3: "Applies standard techniques to design user journeys, wireframes, and interactive prototypes.",
      4: "Plans and drives user experience design activities for complex digital products.",
      5: "Leads UX design direction and evolves design systems across multiple products.",
      6: "Sets organisational user experience design standards and governance.",
    },
  },
  {
    code: "SINT",
    name: "Systems integration and build",
    category: "Development and implementation",
    isCoreDigital: false,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Planning and implementing activities to synthesise system components into operational products.",
    levelDescriptors: {
      2: "Produces software builds from source code and executes basic integration scripts.",
      3: "Defines software build procedures and integrates APIs, packages, and third-party services.",
      4: "Provides technical expertise to enable automated CI/CD integration of complex systems.",
      5: "Identifies, evaluates and manages adoption of build and integration tools and pipelines.",
      6: "Establishes enterprise-wide integration standards and release build governance.",
    },
  },
  {
    code: "DATS",
    name: "Data science",
    category: "Development and implementation",
    isCoreDigital: false,
    validLevels: [2, 3, 4, 5, 6, 7],
    summary:
      "Developing understanding and insight from data using scientific techniques, ML and analytics.",
    levelDescriptors: {
      2: "Assists in cleaning datasets and running basic exploratory analysis scripts.",
      3: "Applies existing data science techniques to build and validate simple models and visualisations.",
      4: "Investigates problem domains and builds, trains, and evaluates machine learning models.",
      5: "Plans and drives all stages of data science solutions and validates statistical rigour.",
      6: "Leads data science capability and embeds analytical practices across the organisation.",
      7: "Directs enterprise-wide data science and AI innovation strategy.",
    },
  },

  // ─── STRATEGY, CHANGE & DOCUMENTATION ───
  {
    code: "INCA",
    name: "Technical documentation & change records",
    category: "People and skills",
    isCoreDigital: true,
    validLevels: [2, 3, 4, 5],
    summary:
      "Maintaining technical reports, configuration records, READMEs, and handover documentation.",
    levelDescriptors: {
      2: "Writes clear READMEs, setup instructions, and basic task/configuration notes.",
      3: "Produces accurate technical documentation, change records, incident reports, and guides.",
      4: "Reviews and maintains technical documentation standards across team repositories.",
      5: "Manages knowledge sharing and documentation strategy across engineering teams.",
    },
  },
  {
    code: "REQM",
    name: "Requirements definition and management",
    category: "Change and transformation",
    isCoreDigital: false,
    validLevels: [2, 3, 4, 5, 6],
    summary:
      "Managing requirements through the entire delivery and operational life cycle.",
    levelDescriptors: {
      2: "Assists in capturing user stories, acceptance criteria, and functional notes.",
      3: "Defines and scopes clear user stories, acceptance criteria, and change requests.",
      4: "Facilitates scoping and business priority-setting for change initiatives.",
      5: "Plans and drives scoping, requirements definition, and prioritisation.",
      6: "Champions requirements management principles across the organisation.",
    },
  },
  {
    code: "PRMG",
    name: "Project management / Agile delivery",
    category: "Change and transformation",
    isCoreDigital: false,
    validLevels: [3, 4, 5, 6, 7],
    summary:
      "Delivering agreed project outcomes through agile ceremonies, sprint tracking, and risk management.",
    levelDescriptors: {
      3: "Participates in sprint planning, tracks tasks on boards, and flags blockers proactively.",
      4: "Defines, documents and carries out small projects or sub-projects, managing risks.",
      5: "Takes full responsibility for medium-scale project delivery.",
      6: "Takes full responsibility for large project delivery and facilitation.",
      7: "Sets organisational strategy governing project management.",
    },
  },
  {
    code: "ARCH",
    name: "Solution architecture",
    category: "Strategy and architecture",
    isCoreDigital: false,
    validLevels: [4, 5, 6],
    summary:
      "Developing and communicating a multi-dimensional solution architecture.",
    levelDescriptors: {
      4: "Contributes to the development of solution architectures in specific technical domains.",
      5: "Leads the development of architectures for complex solutions.",
      6: "Directs architecture governance and strategic technical decisions.",
    },
  },
  {
    code: "RLMT",
    name: "Stakeholder relationship management",
    category: "Relationships and engagement",
    isCoreDigital: false,
    validLevels: [3, 4, 5, 6, 7],
    summary:
      "Systematically analysing, managing and influencing stakeholder relationships.",
    levelDescriptors: {
      3: "Communicates progress, demos features, and gathers feedback clearly from clients or mentors.",
      4: "Deals with problems and issues, managing resolutions and stakeholder expectations.",
      5: "Identifies communications and relationship needs of stakeholder groups.",
      6: "Leads the development of comprehensive stakeholder management strategies.",
      7: "Determines strategic approach to stakeholder objectives and requirements.",
    },
  },
];

export const getSfiaSkillByCode = (
  code: string,
): SfiaSkillDefinition | undefined => SFIA_CATALOG.find((s) => s.code === code);
