import { useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  FaArrowLeft,
  FaBriefcase,
  FaCalendarAlt,
  FaCheck,
  FaDownload,
  FaEdit,
  FaEnvelope,
  FaEye,
  FaGraduationCap,
  FaGripVertical,
  FaMagic,
  FaMapMarkerAlt,
  FaPlus,
  FaRegSave,
  FaTrash,
  FaTimes,
  FaUpload,
  FaUser,
} from 'react-icons/fa';
import CVTemplateSelector, { TEMPLATES } from '../../components/cv-templates/CVTemplateSelector';
import CVTemplateRenderer, { sampleCVData, type CVData, type CVTemplateId } from '../../components/cv-templates/CVTemplateRenderer';
import { SubscriptionUpgradeDialog } from '../../components/subscriptions/SubscriptionUpgradeDialog';
import { useAuth } from '../../context/AuthContext';
import {
  getAccountTypeLabel,
  getRequiredPlanForEntitlement,
  useSubscriptions,
  type SubscriptionUpgradePlan,
} from '../../context/SubscriptionContext';
import { startSeekerFreeTrial } from '../../services/api';
import {
  getSeekerProfile,
  getSeekerProfilePicture,
  getAiRateLimitCopy,
  isAiRateLimitError,
  request,
  updateSeekerCV,
  updateSeekerProfile,
  uploadSeekerProfilePicture,
  uploadSeekerResume,
  deleteSeekerProfilePicture,
  PROFILE_IMAGE_UPDATED_EVENT,
  deleteSeekerResume,
  type CertificationItem as ApiCertificationItem,
  type EducationItem as ApiEducationItem,
  type ExperienceItem as ApiExperienceItem,
  type LanguageItem as ApiLanguageItem,
  type SeekerAvailability,
  requestProfileAssistant,
  requestCvOptimizer,
  getAdvancedProfileStrength,
} from '../../services/api';
import { createCvFileName } from '../../utils/cvFileName.js';
import {
  cvExportSectionLabels,
  getAvailableCvExportSections,
  getFullCvExportData,
  getSelectedCvExportData,
  type CvExportSection,
} from '../../utils/cvExportData';
import { getLanguageSuggestions } from '../../data/languageSuggestions';
import { getUserScopedImageUrl, type UserScopedImage } from '../../utils/profileImageState';

type StepKey = 'personal' | 'summary' | 'experience' | 'education' | 'skills' | 'certifications' | 'languages' | 'projects' | 'linkedin' | 'review';

type ExperienceItem = {
  id: string;
  jobTitle: string;
  company: string;
  startDate: string;
  endDate: string;
  currentlyWorking: boolean | null;
  description: string;
};

type EducationItem = {
  id: string;
  degree: string;
  school: string;
  year: string;
  details?: string;
};

type CertificationItem = {
  id: string;
  name: string;
  issuer: string;
};

type LanguageItem = {
  id: string;
  name: string;
  proficiency: string;
};

type ProjectItem = {
  id: string;
  name: string;
  description: string;
  technologies: string[];
  projectUrl: string;
  githubUrl: string;
  startDate: string;
  endDate: string;
};

type ProfileState = {
  personalInfo: {
    fullName: string;
    title: string;
    email: string;
    phone: string;
    location: string;
    linkedin: string;
    website: string;
    summary: string;
  };
  availability: SeekerAvailability;
  availabilityIntroStartedAt: string | null;
  availabilityIntroExpiresAt: string | null;
  experience: ExperienceItem[];
  education: EducationItem[];
  skills: string[];
  certifications: CertificationItem[];
  languages: LanguageItem[];
  projects: ProjectItem[];
};

type AddPanel = 'skill' | 'qualification' | null;
type CvExportFormat = 'pdf' | 'docx' | 'txt';
type CvExportContent = 'selected' | 'full';
type CvWorkflowMode = 'template' | 'uploaded' | 'imported' | 'import-review';
type CvImportStatus = 'idle' | 'processing' | 'review' | 'editing-imported';
type ImportedCvData = {
  fullName: string | null;
  professionalTitle: string | null;
  bio: string | null;
  email: string | null;
  phone: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  website: string | null;
  experience: Array<Omit<ExperienceItem, 'currentlyWorking'> & { currentlyWorking: boolean | null }> | null;
  education: EducationItem[] | null;
  skills: string[] | null;
  certifications: CertificationItem[] | null;
  languages: Array<Omit<LanguageItem, 'proficiency'> & { proficiency: string }> | null;
  projects: ProjectItem[] | null;
  linkedinUrl: string | null;
};
type ImportListKey = 'experience' | 'education' | 'skills' | 'certifications' | 'languages' | 'projects';
type ImportListSelections = Record<ImportListKey, string[]>;
type ImportListReplacement = Record<ImportListKey, boolean>;
type ImportedEntryByKey = {
  experience: ExperienceItem;
  education: EducationItem;
  certifications: CertificationItem;
  languages: LanguageItem;
  projects: ProjectItem;
};
type ResumeImportResponse = {
  success: true;
  data: {
    source: { format: string; filename: string | null };
    requiresReview: boolean;
    extraction: { method: string; aiUsed: boolean };
    confidence: { overall: number; fields: Record<string, number> };
    warnings: string[];
    cv: ImportedCvData;
  };
};
type ProfileNotification = {
  title: string;
  message: string;
  tone: 'success' | 'info' | 'error';
};

type ProfileValidationIssue = {
  path: string;
  message: string;
  displayMessage: string;
  guidance?: string;
  step: StepKey;
};

const validationFieldLabels: Record<string, string> = {
  jobTitle: 'Job title',
  company: 'Company name',
  startDate: 'Start date',
  endDate: 'End date',
  degree: 'Degree',
  school: 'School name',
  year: 'Year',
  name: 'Name',
  issuer: 'Issuer',
  proficiency: 'Proficiency',
  description: 'Description',
  technologies: 'Technologies',
  projectUrl: 'Project URL',
  githubUrl: 'GitHub URL',
  bio: 'Profile summary',
  linkedinUrl: 'LinkedIn URL',
  website: 'Website URL',
  fullName: 'Full name',
  professionalTitle: 'Professional title',
  country: 'Country',
  state: 'State or region',
  city: 'City',
  skills: 'Skills',
};

const validationSectionLabels: Record<string, { label: string; step: StepKey }> = {
  experience: { label: 'Experience', step: 'experience' },
  education: { label: 'Education', step: 'education' },
  certifications: { label: 'Certification', step: 'certifications' },
  languages: { label: 'Language', step: 'languages' },
  projects: { label: 'Project', step: 'projects' },
  bio: { label: 'Profile summary', step: 'summary' },
  linkedinUrl: { label: 'LinkedIn', step: 'linkedin' },
  website: { label: 'Website', step: 'linkedin' },
  fullName: { label: 'Personal details', step: 'personal' },
  professionalTitle: { label: 'Personal details', step: 'personal' },
  country: { label: 'Personal details', step: 'personal' },
  state: { label: 'Personal details', step: 'personal' },
  city: { label: 'Personal details', step: 'personal' },
  skills: { label: 'Skills', step: 'skills' },
};

const humanizeValidationPart = (part: string) => part
  .replace(/([a-z])([A-Z])/g, '$1 $2')
  .replace(/[-_]+/g, ' ')
  .replace(/\b\w/g, (character) => character.toUpperCase());

const formatProfileValidationIssues = (details: unknown): ProfileValidationIssue[] => {
  const rawIssues = Array.isArray(details)
    ? details
    : details && typeof details === 'object' && Array.isArray((details as { errors?: unknown }).errors)
      ? (details as { errors: unknown[] }).errors
      : [];

  return rawIssues.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const rawPath = String((entry as { field?: unknown }).field ?? '').trim();
    const message = String((entry as { message?: unknown }).message ?? 'Please check this field.').trim();
    if (!rawPath) return [];

    const parts = rawPath.split('.');
    const sectionKey = parts[0];
    const index = /^\d+$/.test(parts[1] ?? '') ? Number(parts[1]) : null;
    const fieldKey = parts[index === null ? 1 : 2] ?? sectionKey;
    const section = validationSectionLabels[sectionKey];
    const fieldLabel = sectionKey === 'certifications' && fieldKey === 'name'
      ? 'Certification name'
      : sectionKey === 'languages' && fieldKey === 'name'
        ? 'Language name'
        : sectionKey === 'projects' && fieldKey === 'name'
          ? 'Project name'
          : validationFieldLabels[fieldKey] ?? humanizeValidationPart(fieldKey);
    const prefix = section
      ? `${section.label}${index === null ? '' : ` ${index + 1}`}`
      : humanizeValidationPart(sectionKey);
    const guidance = rawPath.match(/^experience\.\d+\.endDate$/)
      ? 'Enter an end date, or select “Currently working here” if you still work there.'
      : undefined;
    const messageWithoutField = message.replace(new RegExp(`^${fieldKey.replace(/[A-Z]/g, (character) => ` ${character.toLowerCase()}`)}(?: name)?\\s*`, 'i'), '').trim();

    return [{
      path: rawPath,
      message,
      displayMessage: `${prefix} — ${fieldLabel}${messageWithoutField ? ` ${messageWithoutField}` : ''}`,
      guidance,
      step: section?.step ?? 'personal',
    }];
  });
};

const steps: Array<{ key: StepKey; label: string; description: string }> = [
  { key: 'personal', label: 'Personal Details', description: 'Add your basic details so employers know who you are.' },
  { key: 'summary', label: 'Profile Summary', description: 'Tell employers a little about your experience and the kind of work you do.' },
  { key: 'experience', label: 'Experience', description: 'Add previous jobs, freelancing, or client work.' },
  { key: 'education', label: 'Education', description: 'Add your education, training, and qualifications.' },
  { key: 'skills', label: 'Skills', description: 'Highlight the abilities and strengths you want employers to notice.' },
  { key: 'certifications', label: 'Qualifications', description: 'Add certificates, awards, or training that support your profile.' },
  { key: 'languages', label: 'Languages', description: 'Share the languages you speak and your level of confidence.' },
  { key: 'projects', label: 'Projects', description: 'Show examples of work you have completed, from client jobs to creative work or services.' },
  { key: 'linkedin', label: 'LinkedIn', description: 'Add your LinkedIn profile to make your CV easier to verify.' },
  { key: 'review', label: 'Review', description: 'Check your final CV and save your progress.' },
];

const skillSuggestions = [
  'Account Management', 'Accounting', 'Agile Methodology', 'Branding', 'Business Analysis',
  'Cloud Computing', 'Communication', 'Content Writing', 'Customer Service', 'Data Analysis',
  'Data Science', 'Digital Marketing', 'Figma', 'Graphic Design', 'HTML', 'JavaScript',
  'Leadership', 'Microsoft Excel', 'Mobile Development', 'Negotiation', 'Product Management',
  'Project Management', 'Public Speaking', 'Python', 'Research', 'Sales', 'SEO', 'Social Media',
  'SQL', 'Teamwork', 'UI Design', 'UX Research', 'Video Editing', 'Web Development',
];

const qualificationSuggestions = [
  'Bachelor of Arts', 'Bachelor of Science', 'Master of Arts', 'Master of Science',
  'Master of Business Administration', 'Doctor of Philosophy', 'Associate Degree',
  'Google Career Certificate', 'Microsoft Certified Professional', 'AWS Certified Cloud Practitioner',
  'Certified ScrumMaster', 'Project Management Professional (PMP)', 'Certified Public Accountant',
  'CompTIA A+', 'Cisco Certified Network Associate', 'Adobe Certified Professional',
  'Professional Certificate', 'Diploma', 'Vocational Certificate', 'Other qualification',
];

const createId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const isValidHttpUrl = (value: string) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

const createEmptyProfileState = (): ProfileState => ({
  personalInfo: {
    fullName: '',
    title: '',
    email: '',
    phone: '',
    location: '',
    linkedin: '',
    website: '',
    summary: '',
  },
  availability: 'NOT_AVAILABLE',
  availabilityIntroStartedAt: null,
  availabilityIntroExpiresAt: null,
  experience: [],
  education: [],
  skills: [],
  certifications: [],
  languages: [],
  projects: [],
});

const formatSubscriptionPrice = (price: number, currency: string | null) => {
  if (!currency || !Number.isFinite(price)) return null;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(price);
  } catch {
    return `${currency} ${price}`;
  }
};

const formatSubscriptionDate = (value: string | null | undefined) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
};

type ProfilePageProps = {
  mode: 'cv' | 'settings';
};

function ProfilePage({ mode }: ProfilePageProps) {
  const { user, token } = useAuth();
  const location = useLocation();
  const [selectedTemplate, setSelectedTemplate] = useState<CVTemplateId>('modern');
  const [savedTemplate, setSavedTemplate] = useState<CVTemplateId>('modern');
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [activeStep, setActiveStep] = useState<StepKey>('personal');
  const [notification, setNotification] = useState<ProfileNotification | null>(null);
  const [uploadedCvName, setUploadedCvName] = useState('');
  const [uploadedCvFile, setUploadedCvFile] = useState<File | null>(null);
  const [cvWorkflowMode, setCvWorkflowMode] = useState<CvWorkflowMode>('template');
  const [workflowBeforeImport, setWorkflowBeforeImport] = useState<CvWorkflowMode>('uploaded');
  const [cvImportStatus, setCvImportStatus] = useState<CvImportStatus>('idle');
  const [importedCvData, setImportedCvData] = useState<ImportedCvData | null>(null);
  const [cvImportWarnings, setCvImportWarnings] = useState<string[]>([]);
  const [cvImportSourceFormat, setCvImportSourceFormat] = useState<string | null>(null);
  const [cvImportExtraction, setCvImportExtraction] = useState<{ method: string; aiUsed: boolean } | null>(null);
  const [cvImportConfidence, setCvImportConfidence] = useState<{ overall: number; fields: Record<string, number> } | null>(null);
  const [selectedImportEntries, setSelectedImportEntries] = useState<ImportListSelections>({
    experience: [], education: [], skills: [], certifications: [], languages: [], projects: [],
  });
  const [replaceImportSections, setReplaceImportSections] = useState<ImportListReplacement>({
    experience: false, education: false, skills: false, certifications: false, languages: false, projects: false,
  });
  const [useImportedScalar, setUseImportedScalar] = useState<Record<string, boolean>>({});
  const [validationIssues, setValidationIssues] = useState<ProfileValidationIssue[]>([]);
  const [isImportConfirmationOpen, setIsImportConfirmationOpen] = useState(false);
  const [profile, setProfile] = useState<ProfileState>(createEmptyProfileState());
  const [loadedProfileSnapshot, setLoadedProfileSnapshot] = useState<ProfileState | null>(null);
  const [isLoadingProfile, setIsLoadingProfile] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [isDownloadingCv, setIsDownloadingCv] = useState(false);
  const [isCvDownloadModalOpen, setIsCvDownloadModalOpen] = useState(false);
  const [cvExportFormat, setCvExportFormat] = useState<CvExportFormat>('pdf');
  const [cvExportContent, setCvExportContent] = useState<CvExportContent>('selected');
  const [cvExportSections, setCvExportSections] = useState<CvExportSection[]>([]);
  const [cvExportError, setCvExportError] = useState('');
  const cvDownloadModalRef = useRef<HTMLElement | null>(null);
  const cvDownloadSubmitRef = useRef<HTMLInputElement | null>(null);
  const cvDownloadTriggerRef = useRef<HTMLElement | null>(null);
  const isDownloadingCvRef = useRef(isDownloadingCv);
  isDownloadingCvRef.current = isDownloadingCv;
  const [profilePictureReference, setProfilePictureReference] = useState<UserScopedImage | null>(null);
  const profilePictureUrl = getUserScopedImageUrl(profilePictureReference, user?.id);
  const [profilePictureBlob, setProfilePictureBlob] = useState<UserScopedImage | null>(null);
  const [profilePictureReloadKey, setProfilePictureReloadKey] = useState(0);
  const [localProfilePicture, setLocalProfilePicture] = useState<UserScopedImage | null>(null);
  const [resumeUrl, setResumeUrl] = useState<string | null>(null);
  const [profilePictureFile, setProfilePictureFile] = useState<File | null>(null);
  const [languageQueries, setLanguageQueries] = useState<Record<string, string>>({});
  const [openLanguageId, setOpenLanguageId] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [onboardingLocation, setOnboardingLocation] = useState({ country: '', state: '', city: '' });
  const [addPanel, setAddPanel] = useState<AddPanel>(null);
  const [addValue, setAddValue] = useState('');
  const [aiRequest, setAiRequest] = useState('Improve my profile summary and identify the strongest profile improvements.');
  const [aiSuggestions, setAiSuggestions] = useState<{ section: string; suggestion: string; reason: string }[]>([]);
  const [aiCvSuggestions, setAiCvSuggestions] = useState<{ section: string; original: string; suggested: string; reason: string }[]>([]);
  const [pendingAiSuggestion, setPendingAiSuggestion] = useState<{
    section: string;
    step: StepKey;
    targetId: string;
    value: string;
  } | null>(null);
  const [aiApprovalModal, setAiApprovalModal] = useState<{
    completedSection: StepKey;
    completedLabel: string;
    nextSection: StepKey | 'review';
    nextLabel: string;
    nextTargetId: string;
  } | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiRateLimitModal, setAiRateLimitModal] = useState<{ retryAfterSeconds: number | null } | null>(null);
  const [aiManualOnlyModal, setAiManualOnlyModal] = useState<{ targetId: string; fieldLabel: string } | null>(null);
  const [profileStrength, setProfileStrength] = useState<{ score: number; dimensions: { label: string; score: number; complete: boolean }[]; strengths: string[]; recommendations: string[] } | null>(null);
  const [profileStrengthError, setProfileStrengthError] = useState('');
  const [upgradeFeature, setUpgradeFeature] = useState<{ entitlementKey: string; featureName: string; requiredPlan?: SubscriptionUpgradePlan } | null>(null);
  const {
    plans,
    subscriptions,
    getSubscription,
    refresh,
    trial,
    trialOffer,
    currentPlan,
    isLoading: isSubscriptionLoading,
    subscriptionError,
  } = useSubscriptions();
  const [isStartingTrial, setIsStartingTrial] = useState(false);
  const [isSettingsSaving, setIsSettingsSaving] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
  const aiRateLimitCloseRef = useRef<HTMLButtonElement | null>(null);
  const aiManualOnlyCloseRef = useRef<HTMLButtonElement | null>(null);
  const navigate = useNavigate();

  const subscriptionUserId = user?.id || '';
  const subscription = subscriptionUserId ? getSubscription(subscriptionUserId) : { status: 'Expired' as const, planId: 'free', renewalDate: '', advancedCvEligible: false, aiEntitlements: [] as string[], seekerId: '', seekerName: '', email: '', startedAt: 'Not started', featured: false };
  const currentSubscription = subscriptions.find((item) => item.seekerId === subscriptionUserId) ?? null;
  const subscriptionRenewalDate = formatSubscriptionDate(currentSubscription?.renewalDate);
  const subscriptionPrice = formatSubscriptionPrice(currentPlan.price, currentPlan.currency);
  const subscriptionStatus = currentSubscription?.status ?? (trial ? 'Trial active' : 'No active subscription');
  const trialEndDate = formatSubscriptionDate(trial?.endAt);
  const currentPlanKey = String(currentPlan?.key ?? 'BASIC').toUpperCase();
  const subscriptionStateResolved = !isSubscriptionLoading && !subscriptionError;
  const hasPaidAvailabilityAccess = ['PROFESSIONAL', 'PREMIUM'].includes(currentPlanKey);
  const availabilityExpiryTime = profile.availabilityIntroExpiresAt
    ? new Date(profile.availabilityIntroExpiresAt).getTime()
    : null;
  const availabilityDaysRemaining = availabilityExpiryTime && Number.isFinite(availabilityExpiryTime)
    ? Math.max(0, Math.ceil((availabilityExpiryTime - Date.now()) / (24 * 60 * 60 * 1000)))
    : null;
  const availabilityAllowanceExpired = availabilityExpiryTime !== null
    && Number.isFinite(availabilityExpiryTime)
    && availabilityExpiryTime <= Date.now();
  const availabilityControlsLocked = subscriptionStateResolved
    && !hasPaidAvailabilityAccess
    && availabilityAllowanceExpired;
  const canonicalEntitlements = Array.isArray(currentPlan?.entitlements) && currentPlan.entitlements.length > 0
    ? currentPlan.entitlements
    : Array.isArray(subscription.aiEntitlements)
      ? subscription.aiEntitlements
      : [];
  const canUseAdvancedCv = canonicalEntitlements.includes('AI_CV_IMPROVEMENT');
  const canUseProfileAssistant = canonicalEntitlements.includes('AI_CV_REVIEW');
  const canUseCvOptimizer = canonicalEntitlements.includes('AI_CV_IMPROVEMENT');
  const canUseProfileStrength = currentPlan?.key?.toUpperCase() === 'PREMIUM' && canonicalEntitlements.includes('PROFILE_STRENGTH');
  const openUpgradePrompt = (entitlementKey: string, featureName: string, requiredPlan?: SubscriptionUpgradePlan) => {
    const resolvedPlan = requiredPlan ?? getRequiredPlanForEntitlement(entitlementKey, plans);
    if (resolvedPlan) setUpgradeFeature({ entitlementKey, featureName, requiredPlan: resolvedPlan });
  };
  const upgradeRequiredPlan = upgradeFeature?.requiredPlan
    ?? (upgradeFeature ? getRequiredPlanForEntitlement(upgradeFeature.entitlementKey, plans) : null);
  const templateSelectionChanged = selectedTemplate !== savedTemplate;
  const selectedTemplateIsAdvanced = TEMPLATES.find((template) => template.style === selectedTemplate)?.advanced ?? false;
  const renderedTemplate: CVTemplateId = selectedTemplateIsAdvanced && !canUseAdvancedCv ? 'modern' : selectedTemplate;
  const cvExportData: CVData = {
    personalInfo: profile.personalInfo,
    summary: profile.personalInfo.summary,
    experience: profile.experience.map((item) => ({ ...item, currentlyWorking: item.currentlyWorking === true })),
    education: profile.education,
    skills: profile.skills.filter(Boolean),
    certifications: profile.certifications,
    languages: profile.languages,
    projects: profile.projects,
  };
  const fullCvExportData = getFullCvExportData(cvExportData);
  const availableCvExportSections = getAvailableCvExportSections(fullCvExportData);
  const selectedCvExportData = getSelectedCvExportData(fullCvExportData, cvExportSections);

  useEffect(() => {
    if (!isCvDownloadModalOpen) return;

    const previouslyFocused = cvDownloadTriggerRef.current;
    const focusFrame = window.requestAnimationFrame(() => cvDownloadSubmitRef.current?.focus());
    const handleModalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!isDownloadingCvRef.current) setIsCvDownloadModalOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = cvDownloadModalRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleModalKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('keydown', handleModalKeyDown);
      previouslyFocused?.focus();
    };
  }, [isCvDownloadModalOpen]);

  const handleStartTrial = async () => {
    if (!token || !trialOffer.available || isStartingTrial) return;
    setIsStartingTrial(true);
    const result = await startSeekerFreeTrial(token);
    if (result.ok) {
      await refresh();
      showNotification({ title: 'Free trial started', message: `Your ${trialOffer.durationDays}-day free trial is now active.`, tone: 'success' });
    } else {
      showNotification({ title: 'Free trial unavailable', message: result.error.message || 'We could not start your free trial.', tone: 'error' });
    }
    setIsStartingTrial(false);
  };

  const handleTemplateSelection = (template: CVTemplateId) => {
    setSelectedTemplate(template);
  };

  const runProfileAssistant = async () => {
    if (!token || !canUseProfileAssistant || isAiLoading) return;
    setIsAiLoading(true); setAiError('');
    const result = await requestProfileAssistant({ professionalTitle: profile.personalInfo.title, bio: profile.personalInfo.summary, skills: profile.skills, experience: profile.experience, education: profile.education, request: aiRequest }, token);
    setIsAiLoading(false);
    if (handleAiRateLimitResult(result)) return;
    if (result.ok) setAiSuggestions(result.data.data.suggestions);
    else {
      if (result.status === 403 && result.error.message.toLowerCase().includes('entitlement')) {
        openUpgradePrompt('AI_CV_REVIEW', 'AI-powered profile review');
      }
      setAiError(result.error.message || 'AI assistance is unavailable.');
    }
  };

  const runCvOptimizer = async () => {
    if (!token || !canUseCvOptimizer || isAiLoading) return;
    setIsAiLoading(true); setAiError('');
    const cv = { personalInfo: profile.personalInfo, summary: profile.personalInfo.summary, experience: profile.experience, education: profile.education, skills: profile.skills, certifications: profile.certifications, languages: profile.languages, projects: profile.projects };
    const result = await requestCvOptimizer({ cv, request: 'Suggest concise, achievement-oriented improvements without inventing facts.' }, token);
    setIsAiLoading(false);
    if (handleAiRateLimitResult(result)) return;
    if (result.ok) setAiCvSuggestions(result.data.data.suggestions);
    else {
      if (result.status === 403 && result.error.message.toLowerCase().includes('entitlement')) {
        openUpgradePrompt('AI_CV_IMPROVEMENT', 'AI CV improvement');
      }
      setAiError(result.error.message || 'AI assistance is unavailable.');
    }
  };

  useEffect(() => {
    if (!token || !canUseProfileStrength) return;
    let isMounted = true;
    void getAdvancedProfileStrength(token).then((result) => {
      if (!isMounted) return;
      if (result.ok) setProfileStrength(result.data.data);
      else {
        if (result.status === 403) openUpgradePrompt('PROFILE_STRENGTH', 'Advanced profile strength');
        setProfileStrengthError(result.error.message || 'Advanced profile strength is unavailable.');
      }
    });
    return () => { isMounted = false; };
  }, [token, canUseProfileStrength]);

  useEffect(() => {
    if (!token) {
      setIsLoadingProfile(false);
      setProfileError('Unable to load profile: no authentication token');
      return;
    }

    let isMounted = true;

    const loadProfile = async () => {
      const result = await getSeekerProfile(token);

      if (!isMounted) {
        return;
      }

      if (!result.ok) {
        const errorMessage = result.status === 401
          ? 'Your session has expired. Please sign in again.'
          : result.status === 403
            ? 'You do not have permission to view this profile.'
            : 'We could not load your profile right now. Please try again.';

        setProfileError(errorMessage);
        setIsLoadingProfile(false);
        return;
      }

      const { user: apiUser, profile: apiProfile } = result.data.data;

      const fullName = `${apiUser.firstName ?? ''} ${apiUser.lastName ?? ''}`.trim();
      const phone = apiUser.phone ? String(apiUser.phone).trim() : '';

      const locationParts = [apiProfile.city, apiProfile.state, apiProfile.country]
        .map((part) => part ? String(part).trim() : '')
        .filter(Boolean);
      const location = locationParts.join(', ');

      const title = apiProfile.professionalTitle ? String(apiProfile.professionalTitle).trim() : '';
      const skills = Array.isArray(apiProfile.skills)
        ? apiProfile.skills.filter((skill) => skill && String(skill).trim().length > 0)
        : [];

      const loadedProfile: ProfileState = {
        personalInfo: {
          fullName,
          title,
          email: apiUser.email ?? '',
          phone,
          location,
          linkedin: apiProfile.linkedinUrl ?? '',
          website: apiProfile.website ?? '',
          summary: apiProfile.bio ?? '',
        },
        availability: apiProfile.availability ?? 'NOT_AVAILABLE',
        availabilityIntroStartedAt: apiProfile.availabilityIntroStartedAt ?? null,
        availabilityIntroExpiresAt: apiProfile.availabilityIntroExpiresAt ?? null,
        experience: apiProfile.experience ?? [],
        education: apiProfile.education ?? [],
        skills,
        certifications: apiProfile.certifications ?? [],
        languages: apiProfile.languages ?? [],
        projects: apiProfile.projects ?? [],
      };
      setProfile(loadedProfile);
      setLoadedProfileSnapshot(loadedProfile);
      setSelectedTemplate(apiProfile.cvTemplate ?? 'modern');
      setSavedTemplate(apiProfile.cvTemplate ?? 'modern');
      setProfilePictureReference(apiProfile.profilePictureUrl && user?.id
        ? { ownerId: user.id, url: apiProfile.profilePictureUrl }
        : null);
      setResumeUrl(apiProfile.resumeUrl ?? null);
      if (apiProfile.resumeUrl) {
        setUploadedCvName('Uploaded resume');
        setCvWorkflowMode('uploaded');
      }
      setOnboardingLocation({
        country: apiProfile.country ?? '',
        state: apiProfile.state ?? '',
        city: apiProfile.city ?? '',
      });

      setProfileError(null);
      setIsLoadingProfile(false);
    };

    void loadProfile();

    return () => {
      isMounted = false;
    };
  }, [token, user?.id]);

  useEffect(() => {
    if (!token || !profilePictureUrl) {
      setProfilePictureBlob(null);
      return undefined;
    }

    let objectUrl: string | null = null;
    let isMounted = true;
    setProfilePictureBlob(null);
    const loadPicture = async () => {
      const response = await getSeekerProfilePicture(token);
      if (!response.ok || !isMounted || !user?.id) return;
      objectUrl = URL.createObjectURL(response.data);
      setProfilePictureBlob({ ownerId: user.id, url: objectUrl });
    };

    void loadPicture();
    return () => {
      isMounted = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [profilePictureReloadKey, profilePictureUrl, token, user?.id]);

  useEffect(() => {
    return () => {
      if (localProfilePicture?.url.startsWith('blob:')) {
        URL.revokeObjectURL(localProfilePicture.url);
      }
    };
  }, [localProfilePicture]);

  useEffect(() => {
    if (!notification) return undefined;

    const timeout = window.setTimeout(() => setNotification(null), 4500);
    return () => window.clearTimeout(timeout);
  }, [notification]);

  useEffect(() => {
    if (!isImportConfirmationOpen) return undefined;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsImportConfirmationOpen(false);
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [isImportConfirmationOpen]);

  useEffect(() => {
    if (!aiRateLimitModal) return undefined;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAiRateLimitModal(null);
    };

    const focusTimer = window.setTimeout(() => {
      aiRateLimitCloseRef.current?.focus();
    }, 0);

    window.addEventListener('keydown', handleEscape);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [aiRateLimitModal]);

  useEffect(() => {
    if (!aiManualOnlyModal) return undefined;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAiManualOnlyModal(null);
    };

    const focusTimer = window.setTimeout(() => {
      aiManualOnlyCloseRef.current?.focus();
    }, 0);

    window.addEventListener('keydown', handleEscape);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [aiManualOnlyModal]);

  const showNotification = (nextNotification: ProfileNotification) => {
    setNotification(nextNotification);
  };

  const handleAiRateLimitResult = <T,>(result: { ok: boolean; status: number; error?: { retryAfterSeconds?: number | null; code?: string; message?: string } }) => {
    if (!result.ok && isAiRateLimitError(result.status, result.error)) {
      setPendingAiSuggestion(null);
      setAiError('');
      setAiRateLimitModal({ retryAfterSeconds: result.error?.retryAfterSeconds ?? null });
      return true;
    }
    return false;
  };

  const getManualOnlyAiTarget = (section: string): { step: StepKey; targetId: string; fieldLabel: string } | null => {
    const normalized = section.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!normalized) return null;

    const manualOnlyTargetMap: Record<string, { step: StepKey; targetId: string; fieldLabel: string }> = {
      'full name': { step: 'personal', targetId: 'profile-full-name-field', fieldLabel: 'Full Name' },
      'email': { step: 'personal', targetId: 'profile-email-field', fieldLabel: 'Email' },
      'phone': { step: 'personal', targetId: 'profile-phone-field', fieldLabel: 'Phone' },
      'location': { step: 'personal', targetId: 'profile-location-field', fieldLabel: 'Location' },
      'linkedin': { step: 'linkedin', targetId: 'linkedin-field', fieldLabel: 'LinkedIn profile URL' },
      'linked in': { step: 'linkedin', targetId: 'linkedin-field', fieldLabel: 'LinkedIn profile URL' },
      education: { step: 'education', targetId: primaryEducationId, fieldLabel: 'Education details' },
      'certification': { step: 'certifications', targetId: primaryCertificationId, fieldLabel: 'Qualification or certificate' },
      'certifications': { step: 'certifications', targetId: primaryCertificationId, fieldLabel: 'Qualification or certificate' },
      qualification: { step: 'certifications', targetId: primaryCertificationId, fieldLabel: 'Qualification or certificate' },
      qualifications: { step: 'certifications', targetId: primaryCertificationId, fieldLabel: 'Qualification or certificate' },
      language: { step: 'languages', targetId: primaryLanguageId, fieldLabel: 'Language' },
      languages: { step: 'languages', targetId: primaryLanguageId, fieldLabel: 'Language' },
    };

    return manualOnlyTargetMap[normalized] ?? null;
  };

  const focusTargetField = (targetId: string) => {
    window.setTimeout(() => {
      const target = document.getElementById(targetId) as HTMLElement | null;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        const end = target.value.length;
        target.setSelectionRange(end, end);
      }
    }, 60);
  };

  const openManualOnlyAiModal = (section: string) => {
    const target = getManualOnlyAiTarget(section);
    if (!target) return;
    setPendingAiSuggestion(null);
    setAiManualOnlyModal({ targetId: target.targetId, fieldLabel: target.fieldLabel });
    setActiveStep(target.step);
  };

  const completionScore = useMemo(() => {
    const onboardingReady = Boolean(
      onboardingLocation.country.trim()
      && onboardingLocation.state.trim()
      && onboardingLocation.city.trim()
      && profile.personalInfo.title.trim()
      && profile.skills.length > 0,
    );

    const cvFields = [
      profile.personalInfo.summary.trim(),
      profile.experience.length > 0 ? 'experience' : '',
      profile.education.length > 0 ? 'education' : '',
      profile.skills.length > 0 ? 'skills' : '',
      profile.certifications.length > 0 ? 'certifications' : '',
      profile.languages.length > 0 ? 'languages' : '',
      profile.projects.length > 0 ? 'projects' : '',
      profile.personalInfo.linkedin.trim(),
    ];

    const filledCvFields = cvFields.filter((value) => String(value).trim() !== '').length;
    const onboardingWeight = onboardingReady ? 50 : 0;
    const cvWeight = Math.min(50, Math.round((filledCvFields / 8) * 50));

    return Math.min(100, onboardingWeight + cvWeight);
  }, [onboardingLocation, profile]);

  const completionMessage = useMemo(() => {
    if (completionScore >= 100) return 'Your profile is complete.';
    if (completionScore >= 75) return 'Great progress! Keep going to complete your CV.';
    if (completionScore >= 50) return 'Your basic profile is complete. Complete your CV to reach 100%.';
    return 'Start with your basics and build your CV step by step.';
  }, [completionScore]);
  const primaryExperienceId = profile.experience[0]?.id ? `experience-description-${profile.experience[0].id}` : 'experience-root';
  const primaryEducationId = profile.education[0]?.id ? `education-degree-${profile.education[0].id}` : 'education-root';
  const primarySkillId = profile.skills.length > 0 ? 'skill-input-0' : 'skills-root';
  const primaryCertificationId = profile.certifications[0]?.id ? `certification-name-${profile.certifications[0].id}` : 'certifications-root';
  const primaryLanguageId = profile.languages[0]?.id ? `language-name-${profile.languages[0].id}` : 'languages-root';
  const primaryProjectId = profile.projects[0]?.id ? `project-description-${profile.projects[0].id}` : 'projects-root';

  const resolveAiEditorTarget = (section: string): { step: StepKey; targetId: string } | null => {
    const normalized = section.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!normalized) return null;

    const matchMap: Record<string, { step: StepKey; targetId: string }> = {
      bio: { step: 'summary', targetId: 'profile-summary-field' },
      summary: { step: 'summary', targetId: 'profile-summary-field' },
      'profile summary': { step: 'summary', targetId: 'profile-summary-field' },
      title: { step: 'personal', targetId: 'profile-title-field' },
      'professional title': { step: 'personal', targetId: 'profile-title-field' },
      experience: { step: 'experience', targetId: primaryExperienceId },
      'work experience': { step: 'experience', targetId: primaryExperienceId },
      education: { step: 'education', targetId: primaryEducationId },
      skills: { step: 'skills', targetId: primarySkillId },
      qualifications: { step: 'certifications', targetId: primaryCertificationId },
      certification: { step: 'certifications', targetId: primaryCertificationId },
      certifications: { step: 'certifications', targetId: primaryCertificationId },
      languages: { step: 'languages', targetId: primaryLanguageId },
      projects: { step: 'projects', targetId: primaryProjectId },
      linkedin: { step: 'linkedin', targetId: 'linkedin-field' },
      'linked in': { step: 'linkedin', targetId: 'linkedin-field' },
    };

    return matchMap[normalized] ?? null;
  };

  const normalizeApprovedAiValue = (section: string, value: string): string => {
    const cleaned = value.replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';

    const instructionPattern = /(?:change|update|replace|rewrite|improve|suggest|recommended)\b/i;
    const quotedMatches = [...cleaned.matchAll(/["'“”‘’]([^"'“”‘’]+)["'“”‘’]/g)].map((match) => match[1].trim()).filter(Boolean);

    if ((instructionPattern.test(cleaned) || /(?:to|with|into)\s*["'“”‘’]/i.test(cleaned)) && quotedMatches.length >= 2) {
      return quotedMatches[quotedMatches.length - 1] ?? cleaned;
    }

    if (quotedMatches.length === 2 && /(?:to|with|into)/i.test(cleaned)) {
      return quotedMatches[quotedMatches.length - 1] ?? cleaned;
    }

    if (section.toLowerCase().includes('title') || section.toLowerCase().includes('summary') || section.toLowerCase().includes('linkedin')) {
      const finalQuote = cleaned.match(/(?:"|“|”|'|‘|’)([^"'“”‘’]+)(?:"|“|”|'|‘|’)\s*$/);
      if (finalQuote?.[1]) return finalQuote[1].trim();
    }

    return cleaned;
  };

  const profileSectionLabels: Record<StepKey, string> = {
    personal: 'Personal Details',
    summary: 'Profile Summary',
    experience: 'Experience',
    education: 'Education',
    skills: 'Skills',
    certifications: 'Qualifications',
    languages: 'Languages',
    projects: 'Projects',
    linkedin: 'LinkedIn',
    review: 'Review',
  };

  const profileStepCompletionOrder: StepKey[] = ['personal', 'summary', 'experience', 'education', 'skills', 'certifications', 'languages', 'projects', 'linkedin', 'review'];
  const optionalProfileSections: StepKey[] = ['certifications', 'languages', 'projects'];

  const getProfileSectionTargetId = (stepKey: StepKey, profileState: ProfileState): string => {
    switch (stepKey) {
      case 'personal':
        return 'profile-title-field';
      case 'summary':
        return 'profile-summary-field';
      case 'experience':
        return profileState.experience[0]?.id ? `experience-description-${profileState.experience[0].id}` : 'experience-root';
      case 'education':
        return profileState.education[0]?.id ? `education-degree-${profileState.education[0].id}` : 'education-root';
      case 'skills':
        return profileState.skills.length > 0 ? 'skill-input-0' : 'skills-root';
      case 'certifications':
        return profileState.certifications[0]?.id ? `certification-name-${profileState.certifications[0].id}` : 'certifications-root';
      case 'languages':
        return profileState.languages[0]?.id ? `language-name-${profileState.languages[0].id}` : 'languages-root';
      case 'projects':
        return profileState.projects[0]?.id ? `project-description-${profileState.projects[0].id}` : 'projects-root';
      case 'linkedin':
        return 'linkedin-field';
      case 'review':
        return 'review';
      default:
        return 'profile-title-field';
    }
  };

  const getProfileSectionCompletionStatus = (stepKey: StepKey, profileState: ProfileState): 'EMPTY' | 'INCOMPLETE' | 'COMPLETE' => {
    switch (stepKey) {
      case 'personal': {
        const personalFields = [
          profileState.personalInfo.fullName.trim(),
          profileState.personalInfo.email.trim(),
          profileState.personalInfo.phone.trim(),
          profileState.personalInfo.location.trim(),
        ].filter(Boolean);
        if (personalFields.length === 0) return 'EMPTY';
        return personalFields.length >= 2 ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'summary': {
        const summary = profileState.personalInfo.summary.trim();
        if (!summary) return 'EMPTY';
        return summary.length < 80 ? 'INCOMPLETE' : 'COMPLETE';
      }
      case 'experience': {
        if (profileState.experience.length === 0) return 'EMPTY';
        const hasMeaningfulExperience = profileState.experience.some((item) => item.jobTitle.trim() && item.company.trim() && item.description.trim());
        return hasMeaningfulExperience ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'education': {
        if (profileState.education.length === 0) return 'EMPTY';
        const hasMeaningfulEducation = profileState.education.some((item) => item.degree.trim() || item.school.trim() || item.year.trim());
        return hasMeaningfulEducation ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'skills': {
        const skills = profileState.skills.map((skill) => skill.trim()).filter(Boolean);
        if (skills.length === 0) return 'EMPTY';
        return skills.length >= 3 ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'certifications': {
        if (profileState.certifications.length === 0) return 'EMPTY';
        const hasMeaningfulCertification = profileState.certifications.some((item) => item.name.trim() || item.issuer.trim());
        return hasMeaningfulCertification ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'languages': {
        if (profileState.languages.length === 0) return 'EMPTY';
        const hasMeaningfulLanguage = profileState.languages.some((item) => item.name.trim() && item.proficiency);
        return hasMeaningfulLanguage ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'projects': {
        if (profileState.projects.length === 0) return 'EMPTY';
        const hasMeaningfulProject = profileState.projects.some((item) => item.name.trim() || item.description.trim() || item.projectUrl.trim());
        return hasMeaningfulProject ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'linkedin': {
        const linkedin = profileState.personalInfo.linkedin.trim();
        if (!linkedin) return 'EMPTY';
        return /^https?:\/\/.+/i.test(linkedin) ? 'COMPLETE' : 'INCOMPLETE';
      }
      case 'review':
        return 'COMPLETE';
      default:
        return 'EMPTY';
    }
  };

  const profileSectionUpdateCount = useMemo(() => {
    return profileStepCompletionOrder
      .filter((step) => step !== 'review')
      .filter((step) => {
        const status = getProfileSectionCompletionStatus(step, profile);
        return status === 'EMPTY' || status === 'INCOMPLETE';
      }).length;
  }, [profile]);

  const profileSectionUpdateText = profileSectionUpdateCount === 0
    ? 'No sections need updates'
    : profileSectionUpdateCount === 1
      ? '1 section needs update'
      : `${profileSectionUpdateCount} sections need updates`;

  const getNextIncompleteProfileSection = (startingFrom: StepKey | null, profileState: ProfileState = profile): StepKey | 'review' => {
    const startIndex = startingFrom ? profileStepCompletionOrder.indexOf(startingFrom) : -1;

    let checked = 0;
    while (checked < profileStepCompletionOrder.length) {
      const index = startIndex === -1
        ? checked
        : (startIndex + 1 + checked) % profileStepCompletionOrder.length;
      const step = profileStepCompletionOrder[index];
      checked += 1;

      if (step === 'review') {
        const requiredSections: StepKey[] = ['personal', 'summary', 'experience', 'education', 'skills', 'linkedin'];
        const allRequiredComplete = requiredSections.every((section) => getProfileSectionCompletionStatus(section, profileState) === 'COMPLETE');
        const optionalSectionsComplete = optionalProfileSections.every((section) => {
          const status = getProfileSectionCompletionStatus(section, profileState);
          return status === 'COMPLETE' || status === 'EMPTY';
        });
        if (allRequiredComplete && optionalSectionsComplete) return 'review';
        continue;
      }

      const status = getProfileSectionCompletionStatus(step, profileState);
      if (status === 'COMPLETE') continue;
      if (optionalProfileSections.includes(step) && status === 'EMPTY') continue;
      return step;
    }

    return 'review';
  };

  const applyAiSuggestionToProfile = (current: ProfileState, section: string, value: string): ProfileState => {
    const normalized = section.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!normalized) return current;

    const approvedValue = normalizeApprovedAiValue(section, value);

    if (normalized === 'bio' || normalized === 'summary' || normalized === 'profile summary') {
      return {
        ...current,
        personalInfo: { ...current.personalInfo, summary: approvedValue },
      };
    }

    if (normalized === 'title' || normalized === 'professional title') {
      return {
        ...current,
        personalInfo: { ...current.personalInfo, title: approvedValue },
      };
    }

    if (normalized === 'experience' || normalized === 'work experience') {
      if (current.experience.length === 0) {
        return {
          ...current,
          experience: [{
            id: createId('experience'),
            jobTitle: '',
            company: '',
            startDate: '',
            endDate: '',
            currentlyWorking: false,
            description: approvedValue,
          }],
        };
      }

      return {
        ...current,
        experience: current.experience.map((item, index) => (index === 0 ? { ...item, description: approvedValue } : item)),
      };
    }

    if (normalized === 'education') {
      if (current.education.length === 0) {
        return {
          ...current,
          education: [{
            id: createId('education'),
            degree: approvedValue,
            school: '',
            year: '',
          }],
        };
      }

      return {
        ...current,
        education: current.education.map((item, index) => (index === 0 ? { ...item, degree: approvedValue } : item)),
      };
    }

    if (normalized === 'skills') {
      const nextSkills = approvedValue
        .split(',')
        .map((skill) => skill.trim())
        .filter(Boolean);
      return { ...current, skills: nextSkills.length > 0 ? nextSkills : current.skills };
    }

    if (normalized === 'qualification' || normalized === 'qualifications' || normalized === 'certification' || normalized === 'certifications') {
      return {
        ...current,
        certifications: current.certifications.length > 0
          ? current.certifications.map((item, index) => (index === 0 ? { ...item, name: approvedValue } : item))
          : [{ id: createId('cert'), name: approvedValue, issuer: '' }],
      };
    }

    if (normalized === 'languages') {
      return {
        ...current,
        languages: current.languages.length > 0
          ? current.languages.map((item, index) => (index === 0 ? { ...item, name: approvedValue } : item))
          : [{ id: createId('language'), name: approvedValue, proficiency: 'Conversational' }],
      };
    }

    if (normalized === 'projects') {
      return {
        ...current,
        projects: current.projects.length > 0
          ? current.projects.map((item, index) => (index === 0 ? { ...item, description: approvedValue } : item))
          : [{ id: createId('project'), name: '', description: approvedValue, technologies: [], projectUrl: '', githubUrl: '', startDate: '', endDate: '' }],
      };
    }

    if (normalized === 'linkedin' || normalized === 'linked in') {
      return {
        ...current,
        personalInfo: { ...current.personalInfo, linkedin: approvedValue },
      };
    }

    return current;
  };

  const applyAiSuggestionToSection = (section: string, value: string) => {
    setProfile((current) => applyAiSuggestionToProfile(current, section, value));
  };

  const handleSuggestionUse = (section: string, value: string) => {
    if (getManualOnlyAiTarget(section)) {
      openManualOnlyAiModal(section);
      return;
    }

    const target = resolveAiEditorTarget(section);
    if (!target) {
      applyAiSuggestionToSection(section, value);
      return;
    }

    setPendingAiSuggestion({ section, step: target.step, targetId: target.targetId, value: normalizeApprovedAiValue(section, value) });
    setActiveStep(target.step);
    window.setTimeout(() => {
      const field = document.getElementById(target.targetId) as HTMLElement | null;
      const previousFocus = document.activeElement as HTMLElement | null;
      field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (field) {
        field.focus();
        if ('setSelectionRange' in field && typeof field.setSelectionRange === 'function') {
          const inputField = field as HTMLInputElement | HTMLTextAreaElement;
          inputField.setSelectionRange(inputField.value.length, inputField.value.length);
        }
      }
      if (previousFocus && previousFocus !== document.activeElement && target.step === 'personal') {
        previousFocus.focus();
      }
    }, 60);
  };

  const handleAiApprovalNext = () => {
    if (!aiApprovalModal) return;

    setAiApprovalModal(null);

    if (aiApprovalModal.nextSection === 'review') {
      setActiveStep('review');
      return;
    }

    setActiveStep(aiApprovalModal.nextSection);
    window.setTimeout(() => {
      const target = document.getElementById(aiApprovalModal.nextTargetId) as HTMLElement | null;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        const end = target.value.length;
        target.setSelectionRange(end, end);
      }
    }, 80);
  };

  const applyPendingAiSuggestion = () => {
    if (!pendingAiSuggestion) return;

    const updatedProfile = applyAiSuggestionToProfile(profile, pendingAiSuggestion.section, pendingAiSuggestion.value);
    const completedSectionKey = pendingAiSuggestion.step;
    const completedLabel = profileSectionLabels[completedSectionKey] ?? pendingAiSuggestion.section;
    const nextSection = getNextIncompleteProfileSection(completedSectionKey, updatedProfile);
    const nextLabel = nextSection === 'review' ? 'Review Profile' : profileSectionLabels[nextSection];

    setProfile(updatedProfile);
    setPendingAiSuggestion(null);
    setAiApprovalModal({
      completedSection: completedSectionKey,
      completedLabel,
      nextSection,
      nextLabel,
      nextTargetId: nextSection === 'review' ? 'review' : getProfileSectionTargetId(nextSection, updatedProfile),
    });
  };

  const renderInlineAiButton = (
    section: 'summary' | 'title' | 'experience' | 'education' | 'skills' | 'certifications' | 'languages' | 'projects' | 'linkedin',
    label: string,
  ) => (
    <button
      type="button"
      className="seeker-inline-ai-button"
      onClick={() => void generateAiSuggestionForSection(section)}
      disabled={isAiLoading || !canUseProfileAssistant}
      aria-busy={isAiLoading}
      aria-live="polite"
    >
      {isAiLoading ? (
        <>
          <span className="leamjobs-spinner" aria-hidden="true" />
          <span>Improving...</span>
        </>
      ) : (
        <>
          <span aria-hidden="true">✨</span>
          <span>{label}</span>
        </>
      )}
    </button>
  );

  const renderAiPreview = (targetId: string, stepKey: StepKey) => {
    if (!pendingAiSuggestion || pendingAiSuggestion.targetId !== targetId || activeStep !== stepKey) return null;

    return (
      <div className="seeker-ai-inline-preview">
        <div className="seeker-ai-inline-preview__header">
          <strong>AI suggestion</strong>
          <span>{pendingAiSuggestion.section}</span>
        </div>
        <p>{pendingAiSuggestion.value}</p>
        <div className="seeker-ai-inline-preview__actions">
          <button type="button" className="seeker-inline-ai-button seeker-inline-ai-button--primary" onClick={applyPendingAiSuggestion}>Use This AI Content</button>
          <button type="button" className="seeker-inline-ai-button" onClick={() => setPendingAiSuggestion(null)}>Keep My Version</button>
        </div>
      </div>
    );
  };

  const startOptimizeProfileFlow = () => {
    setPendingAiSuggestion(null);
    setAiError('');
    setActiveStep('personal');
    document.getElementById('seeker-profile-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const generateAiSuggestionForSection = async (section: 'summary' | 'title' | 'experience' | 'education' | 'skills' | 'certifications' | 'languages' | 'projects' | 'linkedin') => {
    if (!token || !canUseProfileAssistant || isAiLoading) return;

    if (getManualOnlyAiTarget(section)) {
      openManualOnlyAiModal(section);
      return;
    }

    setIsAiLoading(true);
    setAiError('');

    try {
      const requestBySection: Record<typeof section, string> = {
        summary: 'Improve my profile summary to be clear, professional, and grounded only in my actual experience.',
        title: 'Give me a professional job title that reflects my skills and experience without inventing facts.',
        experience: 'Improve this work experience description to sound clearer, more professional, and more achievement-focused without inventing facts.',
        education: 'Improve this education entry to be clearer and more professional while preserving the actual facts.',
        skills: 'Suggest a concise, relevant set of professional skills based only on the seeker profile and experience.',
        certifications: 'Suggest relevant professional certifications or qualifications based only on the profile and current experience.',
        languages: 'Suggest a polished language entry and professional proficiency label based only on the profile.',
        projects: 'Improve this project or work sample description to sound more polished and outcome-focused without inventing facts.',
        linkedin: 'Help me craft a clear, professional LinkedIn profile value without inventing qualifications or achievements.',
      };

      const response = await requestProfileAssistant({
        professionalTitle: profile.personalInfo.title,
        bio: profile.personalInfo.summary,
        skills: profile.skills,
        experience: profile.experience,
        education: profile.education,
        request: requestBySection[section],
      }, token);

      if (handleAiRateLimitResult(response)) return;
      if (!response.ok) {
        setAiError(response.error.message || 'AI assistance is unavailable.');
        return;
      }

      const suggestions = response.data.data.suggestions ?? [];
      const allowedSections = {
        summary: ['summary', 'bio', 'profile summary'],
        title: ['title', 'professional title'],
        experience: ['experience', 'work experience', 'role description', 'job description'],
        education: ['education'],
        skills: ['skills'],
        certifications: ['certifications', 'qualification', 'qualifications', 'certification'],
        languages: ['languages', 'language'],
        projects: ['projects', 'project', 'work sample'],
        linkedin: ['linkedin', 'linked in'],
      } satisfies Record<typeof section, string[]>;

      const nextSuggestion = suggestions.find((item) => {
        const normalized = item.section.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        return allowedSections[section].includes(normalized);
      }) ?? suggestions[0];

      if (!nextSuggestion) {
        setAiError('AI returned no field-specific suggestion for this section.');
        return;
      }

      const suggestedSection = nextSuggestion.section || section;
      const manualOnlyTarget = getManualOnlyAiTarget(suggestedSection);
      if (manualOnlyTarget) {
        openManualOnlyAiModal(suggestedSection);
        return;
      }

      const target = resolveAiEditorTarget(suggestedSection);
      if (!target) {
        setAiError('This field cannot currently be opened directly from AI suggestions.');
        return;
      }

      setPendingAiSuggestion({
        section: suggestedSection,
        step: target.step,
        targetId: target.targetId,
        value: normalizeApprovedAiValue(suggestedSection, nextSuggestion.suggestion),
      });
      setActiveStep(target.step);
      window.setTimeout(() => {
        const field = document.getElementById(target.targetId) as HTMLElement | null;
        field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        field?.focus();
      }, 60);
    } finally {
      setIsAiLoading(false);
    }
  };

  const currentStepIndex = steps.findIndex((step) => step.key === activeStep);
  const currentStep = steps[currentStepIndex] ?? steps[0];
  const isFinalStep = activeStep === 'review';

  const goToStep = (direction: number) => {
    const nextIndex = Math.max(0, Math.min(steps.length - 1, currentStepIndex + direction));
    setActiveStep(steps[nextIndex].key);
  };

  const shouldShowSkipForStep = (stepKey: StepKey) => {
    if (stepKey === 'personal') return false;
    if (stepKey === 'summary') return !profile.personalInfo.summary.trim();
    if (stepKey === 'experience') return profile.experience.length === 0;
    if (stepKey === 'education') return profile.education.length === 0;
    if (stepKey === 'skills') return profile.skills.length === 0;
    if (stepKey === 'certifications') return profile.certifications.length === 0;
    if (stepKey === 'languages') return profile.languages.length === 0;
    if (stepKey === 'projects') return profile.projects.length === 0;
    if (stepKey === 'linkedin') return !profile.personalInfo.linkedin.trim();
    return false;
  };

  const renderStepControls = (stepKey: StepKey) => {
    const skipVisible = shouldShowSkipForStep(stepKey);

    return (
      <div className="seeker-step-actions">
        <div className="seeker-step-actions__left">
          {currentStepIndex > 0 && (
            <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={() => goToStep(-1)}>
              Back
            </button>
          )}
        </div>
        <div className="seeker-step-actions__right">
          {skipVisible && !isFinalStep && (
            <button type="button" className="seeker-step-button seeker-step-button--ghost" onClick={() => goToStep(1)}>
              Skip for now
            </button>
          )}
          <button type="button" className="seeker-step-button seeker-step-button--primary" onClick={isFinalStep ? handleUpdateProfile : () => goToStep(1)} disabled={isFinalStep && isSaving} aria-busy={isFinalStep && isSaving}>
            {isFinalStep && isSaving ? <span className="leamjobs-spinner" aria-hidden="true" /> : null}
            {isFinalStep ? (isSaving ? 'Updating...' : 'Finish Optimization') : 'Continue'}
          </button>
        </div>
      </div>
    );
  };

  const renderReviewStatus = (isComplete: boolean, completeText: string) => (
    <span className={isComplete ? 'seeker-step-review__status seeker-step-review__status--complete' : 'seeker-step-review__status'}>
      {isComplete ? `✓ ${completeText}` : '○ Not added'}
    </span>
  );

  const updatePersonalInfo = (field: keyof ProfileState['personalInfo'], value: string) => {
    setProfile((current) => ({
      ...current,
      personalInfo: {
        ...current.personalInfo,
        [field]: value,
      },
    }));
  };

  const updateExperience = (id: string, field: keyof ExperienceItem, value: string | boolean) => {
    setProfile((current) => ({
      ...current,
      experience: current.experience.map((item) => item.id === id ? { ...item, [field]: value } : item),
    }));
  };

  const addExperience = () => {
    setProfile((current) => ({
      ...current,
      experience: [...current.experience, {
        id: createId('experience'),
        jobTitle: '',
        company: '',
        startDate: '',
        endDate: '',
        currentlyWorking: false,
        description: '',
      }],
    }));
  };

  const removeExperience = (id: string) => {
    setProfile((current) => ({
      ...current,
      experience: current.experience.filter((item) => item.id !== id),
    }));
  };

  const updateEducation = (id: string, field: keyof EducationItem, value: string) => {
    setProfile((current) => ({
      ...current,
      education: current.education.map((item) => item.id === id ? { ...item, [field]: value } : item),
    }));
  };

  const addEducation = () => {
    setProfile((current) => ({
      ...current,
      education: [...current.education, {
        id: createId('education'),
        degree: '',
        school: '',
        year: '',
      }],
    }));
  };

  const removeEducation = (id: string) => {
    setProfile((current) => ({
      ...current,
      education: current.education.filter((item) => item.id !== id),
    }));
  };

  const openAddPanel = (panel: Exclude<AddPanel, null>) => {
    setAddPanel(panel);
    setAddValue('');
    setActiveStep(panel === 'skill' ? 'skills' : 'certifications');
  };

  const closeAddPanel = () => {
    setAddPanel(null);
    setAddValue('');
  };

  const commitAddValue = () => {
    const value = addValue.trim();
    if (!value || !addPanel) return;

    if (addPanel === 'skill') {
      setProfile((current) => ({
        ...current,
        skills: current.skills.includes(value) ? current.skills : [...current.skills, value],
      }));
    } else {
      setProfile((current) => ({
        ...current,
        certifications: [...current.certifications, { id: createId('cert'), name: value, issuer: '' }],
      }));
    }

    closeAddPanel();
  };

  const updateSkill = (index: number, value: string) => {
    setProfile((current) => ({
      ...current,
      skills: current.skills.map((skill, skillIndex) => skillIndex === index ? value : skill),
    }));
  };

  const removeSkill = (index: number) => {
    setProfile((current) => ({
      ...current,
      skills: current.skills.filter((_, skillIndex) => skillIndex !== index),
    }));
  };

  const addCertification = () => {
    setProfile((current) => ({
      ...current,
      certifications: [...current.certifications, { id: createId('cert'), name: '', issuer: '' }],
    }));
  };

  const updateCertification = (id: string, field: keyof CertificationItem, value: string) => {
    setProfile((current) => ({
      ...current,
      certifications: current.certifications.map((item) => item.id === id ? { ...item, [field]: value } : item),
    }));
  };

  const removeCertification = (id: string) => {
    setProfile((current) => ({
      ...current,
      certifications: current.certifications.filter((item) => item.id !== id),
    }));
  };

  const addLanguage = () => {
    setProfile((current) => ({
      ...current,
      languages: [...current.languages, { id: createId('language'), name: '', proficiency: 'Professional' }],
    }));
  };

  const updateLanguage = (id: string, field: keyof LanguageItem, value: string) => {
    if (field === 'name' && profile.languages.some((item) => item.id !== id && item.name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase())) {
      showNotification({ title: 'Duplicate language', message: 'That language is already in your profile.', tone: 'error' });
      return;
    }

    setProfile((current) => ({
      ...current,
      languages: current.languages.map((item) => item.id === id ? { ...item, [field]: value } as LanguageItem : item),
    }));
  };

  const selectLanguage = (id: string, name: string) => {
    updateLanguage(id, 'name', name);
    setLanguageQueries((current) => ({ ...current, [id]: name }));
    setOpenLanguageId(null);
  };

  const removeLanguage = (id: string) => {
    setProfile((current) => ({ ...current, languages: current.languages.filter((item) => item.id !== id) }));
  };

  const addProject = () => {
    setProfile((current) => ({
      ...current,
      projects: [...current.projects, {
        id: createId('project'), name: '', description: '', technologies: [], projectUrl: '', githubUrl: '', startDate: '', endDate: '',
      }],
    }));
  };

  const updateProject = (id: string, field: keyof ProjectItem, value: string | string[]) => {
    setProfile((current) => ({
      ...current,
      projects: current.projects.map((item) => item.id === id ? { ...item, [field]: value } as ProjectItem : item),
    }));
  };

  const removeProject = (id: string) => {
    setProfile((current) => ({ ...current, projects: current.projects.filter((item) => item.id !== id) }));
  };

  const updateProjectTechnologies = (id: string, value: string) => {
    const seen = new Set<string>();
    const technologies = value.split(',').map((technology) => technology.trim()).filter((technology) => {
      const key = technology.toLocaleLowerCase();
      if (!technology || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    updateProject(id, 'technologies', technologies);
  };

  const filteredSuggestions = (suggestions: string[]) => suggestions
    .filter((suggestion) => suggestion.toLowerCase().includes(addValue.trim().toLowerCase()))
    .slice(0, 8);

  const getValidationIssue = (path: string) => validationIssues.find((issue) => issue.path === path);

  const renderValidationMessage = (path: string) => {
    const issue = getValidationIssue(path);
    if (!issue) return null;
    return <span className="seeker-field-error" id={`${path.replace(/[^a-z0-9]+/gi, '-')}-error`}><span>{issue.message}</span>{issue.guidance && <small>{issue.guidance}</small>}</span>;
  };

  const renderAddPanel = (panel: Exclude<AddPanel, null>) => {
    const isSkillPanel = panel === 'skill';
    const suggestions = isSkillPanel ? skillSuggestions : qualificationSuggestions;
    const matchingSuggestions = filteredSuggestions(suggestions);

    return (
      <div className="seeker-add-panel">
        <div className="seeker-add-panel__header">
          <div>
            <strong>{isSkillPanel ? 'Add a skill' : 'Add a qualification'}</strong>
            <span>Type your own or choose a suggestion.</span>
          </div>
          <button type="button" onClick={closeAddPanel}>Cancel</button>
        </div>
        <div className="seeker-add-panel__input-row">
          <input
            autoFocus
            type="text"
            value={addValue}
            placeholder={isSkillPanel ? 'e.g. Product Design' : 'e.g. Bachelor of Science'}
            onChange={(event) => setAddValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitAddValue();
              }
            }}
          />
          <button type="button" onClick={commitAddValue} disabled={!addValue.trim()}>Done</button>
        </div>
        {matchingSuggestions.length > 0 && (
          <div className="seeker-add-panel__suggestions" aria-label={`${isSkillPanel ? 'Skill' : 'Qualification'} suggestions`}>
            {matchingSuggestions.map((suggestion) => (
              <button type="button" key={suggestion} onClick={() => setAddValue(suggestion)}>{suggestion}</button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const handleUpdateProfile = async (): Promise<boolean> => {
    if (!token || isSaving) return false;

    setValidationIssues([]);

    const incompleteCvItems: ProfileValidationIssue[] = [];
    profile.experience.forEach((item, index) => {
      const fields: Array<[keyof ExperienceItem, string]> = [
        ['jobTitle', 'Enter a job title or remove this experience entry.'],
        ['company', 'Enter the company or remove this experience entry.'],
        ['startDate', 'Enter a start date or remove this experience entry.'],
      ];
      fields.forEach(([field, guidance]) => {
        if (!String(item[field] ?? '').trim()) incompleteCvItems.push({
          path: `experience.${index}.${field}`,
          message: `${field === 'jobTitle' ? 'Job title' : field === 'company' ? 'Company' : 'Start date'} is required`,
          displayMessage: guidance,
          guidance,
          step: 'experience',
        });
      });
      if (!item.currentlyWorking && !item.endDate.trim()) incompleteCvItems.push({
        path: `experience.${index}.endDate`,
        message: 'End date is required',
        displayMessage: 'Enter an end date, or confirm that you currently work here.',
        guidance: 'Enter an end date, or select “Currently working here” if you still work there.',
        step: 'experience',
      });
    });
    profile.education.forEach((item, index) => {
      ([
        ['degree', 'Degree'],
        ['school', 'School'],
        ['year', 'Year'],
      ] as const).forEach(([field, label]) => {
        if (!item[field].trim()) incompleteCvItems.push({
          path: `education.${index}.${field}`,
          message: `${label} is required`,
          displayMessage: `Add the ${label.toLowerCase()} or remove this education entry.`,
          guidance: `Add the ${label.toLowerCase()} or remove this education entry.`,
          step: 'education',
        });
      });
    });
    profile.certifications.forEach((item, index) => {
      ([
        ['name', 'Qualification name'],
        ['issuer', 'Issuer'],
      ] as const).forEach(([field, label]) => {
        if (!item[field].trim()) incompleteCvItems.push({
          path: `certifications.${index}.${field}`,
          message: `${label} is required`,
          displayMessage: `Add the ${label.toLowerCase()} or remove this qualification.`,
          guidance: `Add the ${label.toLowerCase()} or remove this qualification.`,
          step: 'certifications',
        });
      });
    });
    profile.projects.forEach((item, index) => {
      if (!item.name.trim()) incompleteCvItems.push({
        path: `projects.${index}.name`,
        message: 'Project name is required',
        displayMessage: 'Add a project name or remove this project.',
        guidance: 'Add a project name or remove this project.',
        step: 'projects',
      });
    });
    profile.languages.forEach((item, index) => {
      if (!item.proficiency) incompleteCvItems.push({
        path: `languages.${index}.proficiency`,
        message: 'Proficiency is required',
        displayMessage: 'Choose a proficiency level you can confirm, or remove this language entry.',
        guidance: 'Choose a proficiency level you can confirm, or remove this language entry.',
        step: 'languages',
      });
    });
    [
      ['linkedinUrl', profile.personalInfo.linkedin],
      ['website', profile.personalInfo.website],
    ].forEach(([field, value]) => {
      const url = String(value).trim();
      if (url && !isValidHttpUrl(url)) incompleteCvItems.push({
        path: field,
        message: 'Enter a valid URL',
        displayMessage: `Enter a valid ${field === 'website' ? 'website' : 'LinkedIn'} URL including https://.`,
        guidance: 'Enter the complete URL including https://.',
        step: 'linkedin',
      });
    });
    if (incompleteCvItems.length > 0) {
      setValidationIssues(incompleteCvItems);
      setActiveStep(incompleteCvItems[0].step);
      showNotification({
        title: 'Complete or remove incomplete CV entries',
        message: `${incompleteCvItems.length} field(s) need attention before saving.`,
        tone: 'error',
      });
      return false;
    }

    const fullNameParts = profile.personalInfo.fullName.trim().split(/\s+/).filter(Boolean);
    if (fullNameParts.length < 2) {
      showNotification({
        title: 'Name required',
        message: 'Enter your first and last name before saving your profile.',
        tone: 'error',
      });
      return false;
    }

    if (uploadedCvFile) {
      setIsUploadingFile(true);
      const uploadResult = await uploadSeekerResume(uploadedCvFile, token);
      setIsUploadingFile(false);
      if (!uploadResult.ok) {
        showNotification({
          title: 'CV upload failed',
          message: uploadResult.error.message || 'We could not upload your selected CV. Your CV details were not saved.',
          tone: 'error',
        });
        return false;
      }
      setResumeUrl(uploadResult.data.data.resumeUrl ?? null);
      setUploadedCvFile(null);
      setCvWorkflowMode('uploaded');
    }

    const shouldPersistTemplate = canUseAdvancedCv || !selectedTemplateIsAdvanced || templateSelectionChanged;
    const cvPayload = {
      bio: profile.personalInfo.summary.trim(),
      education: profile.education as ApiEducationItem[],
      experience: profile.experience.map((item) => ({
        ...item,
        endDate: item.currentlyWorking && !item.endDate.trim() ? 'Present' : item.endDate,
      })) as ApiExperienceItem[],
      certifications: profile.certifications as ApiCertificationItem[],
      languages: profile.languages as ApiLanguageItem[],
      projects: profile.projects,
      linkedinUrl: profile.personalInfo.linkedin.trim(),
      website: profile.personalInfo.website.trim(),
      ...(shouldPersistTemplate ? { cvTemplate: selectedTemplate } : {}),
    };

    setIsSaving(true);
    const cvResult = await updateSeekerCV(cvPayload, token);

    if (!cvResult.ok) {
      setIsSaving(false);
      const issues = cvResult.status === 400 ? formatProfileValidationIssues(cvResult.error.details) : [];
      if (issues.length > 0) {
        setValidationIssues(issues);
        setActiveStep(issues[0].step);
      }
      const message = issues.length > 0
        ? 'Review the highlighted fields and correct them before saving.'
        : cvResult.status === 400
          ? 'Please check the profile fields and try again.'
        : cvResult.status === 401
          ? 'Your session has expired. Please sign in again.'
          : cvResult.status === 403
            ? 'You do not have permission to update this profile.'
            : 'We could not save your CV right now. Please try again.';
      showNotification({ title: issues.length > 0 ? 'Please fix the following before saving' : 'Save failed', message, tone: 'error' });
      return false;
    }

    setSavedTemplate(selectedTemplate);

    const incompleteProfileFields = [
      !onboardingLocation.country.trim() ? 'country' : '',
      !onboardingLocation.state.trim() ? 'state or region' : '',
      !onboardingLocation.city.trim() ? 'city' : '',
      !profile.personalInfo.title.trim() ? 'professional title' : '',
      profile.skills.length === 0 ? 'at least one skill' : '',
    ].filter(Boolean);
    const profileFieldsAreReady = incompleteProfileFields.length === 0;
    const availabilityChanged = profile.availability !== loadedProfileSnapshot?.availability;
    let savedProfile = profile;

    if (profileFieldsAreReady || availabilityChanged) {
      const profileResult = await updateSeekerProfile({
        ...(availabilityChanged ? { availability: profile.availability } : {}),
        ...(profileFieldsAreReady ? {
          fullName: profile.personalInfo.fullName.trim(),
          country: onboardingLocation.country.trim(),
          state: onboardingLocation.state.trim(),
          city: onboardingLocation.city.trim(),
          professionalTitle: profile.personalInfo.title.trim(),
          skills: profile.skills.map((skill) => skill.trim()).filter(Boolean),
        } : {}),
      }, token);

      if (!profileResult.ok) {
        setIsSaving(false);
        if (profileResult.status === 403 && profileResult.error.code?.startsWith('BASIC_AVAILABILITY_')) {
          const currentProfile = { ...profile, availability: 'NOT_AVAILABLE' as const };
          setProfile(currentProfile);
          setLoadedProfileSnapshot((current) => current ? { ...current, availability: 'NOT_AVAILABLE' } : current);
          showNotification({
            title: 'Availability updated',
            message: profileResult.error.message,
            tone: 'info',
          });
          return false;
        }
        const issues = profileResult.status === 400 ? formatProfileValidationIssues(profileResult.error.details) : [];
        if (issues.length > 0) {
          setValidationIssues(issues);
          setActiveStep(issues[0].step);
        }
        const message = issues.length > 0
          ? 'Review the highlighted fields and correct them before saving.'
          : profileResult.status === 400
            ? 'Your personal profile fields are incomplete or invalid.'
          : profileResult.status === 401
            ? 'Your session has expired. Please sign in again.'
            : profileResult.status === 403
              ? 'You do not have permission to update this profile.'
              : 'Your CV was saved, but personal details could not be updated.';
        showNotification({ title: issues.length > 0 ? 'Please fix the following before saving' : 'Partial save', message, tone: 'error' });
        return false;
      }
      savedProfile = {
        ...profile,
        availability: profileResult.data.data.availability,
        availabilityIntroStartedAt: profileResult.data.data.availabilityIntroStartedAt,
        availabilityIntroExpiresAt: profileResult.data.data.availabilityIntroExpiresAt,
      };
      setProfile(savedProfile);
    }

    if (!profileFieldsAreReady) {
      setIsSaving(false);
      if (availabilityChanged) {
        setLoadedProfileSnapshot(savedProfile);
        showNotification({
          title: 'Availability updated',
          message: 'Your availability has been saved. Complete your profile details to update your full profile.',
          tone: 'success',
        });
        return false;
      }
      showNotification({
        title: 'CV updated, profile incomplete',
        message: `Complete your ${incompleteProfileFields.join(', ')} to update your full profile.`,
        tone: 'info',
      });
      return false;
    }

    setIsSaving(false);
    showNotification({
      title: 'Profile updated successfully',
      message: 'Your profile and CV template changes have been saved.',
      tone: 'success',
    });
    setLoadedProfileSnapshot(savedProfile);
    return true;
  };

  const handleSaveSettings = async () => {
    if (!token || isSettingsSaving || isSaving) return;

    const fullName = profile.personalInfo.fullName.trim();
    const fullNameIsValid = fullName.split(/\s+/).filter(Boolean).length >= 2;
    const phone = profile.personalInfo.phone.trim();
    const phoneChanged = phone !== (loadedProfileSnapshot?.personalInfo.phone.trim() ?? '');
    if (!fullNameIsValid && !phoneChanged) {
      showNotification({
        title: 'Name required',
        message: 'Enter your first and last name before saving your profile settings.',
        tone: 'error',
      });
      return;
    }

    const incompleteFields = [
      !onboardingLocation.country.trim() ? 'country' : '',
      !onboardingLocation.state.trim() ? 'state or region' : '',
      !onboardingLocation.city.trim() ? 'city' : '',
      !profile.personalInfo.title.trim() ? 'professional title' : '',
      profile.skills.length === 0 ? 'at least one skill in My CV' : '',
    ].filter(Boolean);
    const availabilityChanged = profile.availability !== loadedProfileSnapshot?.availability;
    const profileDetailsReady = incompleteFields.length === 0 && fullNameIsValid;

    if (!profileDetailsReady && !availabilityChanged && !phoneChanged) {
      showNotification({
        title: 'Profile settings not saved',
        message: `Complete your ${incompleteFields.join(', ')} before saving these profile settings.`,
        tone: 'info',
      });
      return;
    }

    setIsSettingsSaving(true);
    const result = await updateSeekerProfile({
      ...(phoneChanged ? { phone: phone || null } : {}),
      ...(availabilityChanged ? { availability: profile.availability } : {}),
      ...(profileDetailsReady ? {
        fullName,
        country: onboardingLocation.country.trim(),
        state: onboardingLocation.state.trim(),
        city: onboardingLocation.city.trim(),
        professionalTitle: profile.personalInfo.title.trim(),
        skills: profile.skills.map((skill) => skill.trim()).filter(Boolean),
      } : {}),
    }, token);
    setIsSettingsSaving(false);

    if (!result.ok) {
      const issues = result.status === 400 ? formatProfileValidationIssues(result.error.details) : [];
      if (issues.length > 0) setValidationIssues(issues);
      if (result.status === 403 && result.error.code?.startsWith('BASIC_AVAILABILITY_')) {
        setProfile((current) => ({ ...current, availability: 'NOT_AVAILABLE' }));
        setLoadedProfileSnapshot((current) => current ? { ...current, availability: 'NOT_AVAILABLE' } : current);
        showNotification({
          title: 'Availability updated',
          message: result.error.message,
          tone: 'info',
        });
        return;
      }
      showNotification({
        title: issues.length > 0 ? 'Please fix the following before saving' : 'Save failed',
        message: issues.length > 0
          ? 'Review the highlighted fields and correct them before saving.'
          : result.error.message || 'We could not save your profile settings. Please try again.',
        tone: 'error',
      });
      return;
    }

    const savedProfile: ProfileState = {
      ...profile,
      availability: result.data.data.availability,
      availabilityIntroStartedAt: result.data.data.availabilityIntroStartedAt,
      availabilityIntroExpiresAt: result.data.data.availabilityIntroExpiresAt,
    };
    setProfile(savedProfile);

    if (!profileDetailsReady) {
      setLoadedProfileSnapshot((current) => current
        ? {
          ...current,
          availability: savedProfile.availability,
          availabilityIntroStartedAt: savedProfile.availabilityIntroStartedAt,
          availabilityIntroExpiresAt: savedProfile.availabilityIntroExpiresAt,
          ...(phoneChanged ? { personalInfo: { ...current.personalInfo, phone } } : {}),
        }
        : current);
      if (phoneChanged) {
        showNotification({
          title: availabilityChanged ? 'Profile settings saved' : 'Phone number saved',
          message: availabilityChanged
            ? 'Your account phone number and availability have been updated.'
            : 'Your account phone number has been updated.',
          tone: 'success',
        });
      } else {
        showNotification({
          title: 'Availability updated',
          message: `Availability is saved. Complete your ${incompleteFields.join(', ')} to update the full profile.`,
          tone: 'success',
        });
      }
      return;
    }

    setLoadedProfileSnapshot(savedProfile);
    showNotification({
      title: 'Profile settings saved',
      message: 'Your personal and professional profile settings have been updated.',
      tone: 'success',
    });
  };

  const hasUnsavedCvChanges = mode === 'cv' && loadedProfileSnapshot !== null && (
    JSON.stringify(profile) !== JSON.stringify(loadedProfileSnapshot)
    || templateSelectionChanged
    || Boolean(uploadedCvFile)
    || cvImportStatus === 'review'
    || cvImportStatus === 'editing-imported'
  );
  const hasUnsavedProfileEdits = hasUnsavedCvChanges;

  useEffect(() => {
    if (mode !== 'cv' || !hasUnsavedCvChanges) return undefined;

    const handleNavigationClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.pathname === location.pathname) return;

      event.preventDefault();
      event.stopPropagation();
      setPendingNavigation(`${destination.pathname}${destination.search}${destination.hash}`);
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };

    document.addEventListener('click', handleNavigationClick, true);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      document.removeEventListener('click', handleNavigationClick, true);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsavedCvChanges, location.pathname, mode]);

  const handleLeaveWithoutSaving = () => {
    if (!pendingNavigation) return;
    const destination = pendingNavigation;
    setPendingNavigation(null);
    navigate(destination);
  };

  const handleSaveBeforeLeaving = async () => {
    if (!pendingNavigation) return;
    const destination = pendingNavigation;
    const saved = await handleUpdateProfile();
    if (!saved) return;
    setPendingNavigation(null);
    navigate(destination);
  };

  const startCvImport = async () => {
    if (!token || !resumeUrl || cvImportStatus === 'processing') return;

    setIsImportConfirmationOpen(false);
    setCvImportStatus('processing');
    const result = await request<ResumeImportResponse>({
      method: 'POST',
      endpoint: '/seeker/profile/resume/import',
      token,
    });

    if (!result.ok) {
      const messages: Record<string, string> = {
        RESUME_NOT_FOUND: 'No uploaded CV was found. Please upload your CV first.',
        UNSUPPORTED_RESUME_FORMAT: 'This CV format cannot be imported. Please use PDF or DOCX.',
        DOC_IMPORT_UNSUPPORTED: 'Word .doc files cannot be imported automatically yet. Convert the CV to PDF or DOCX and upload it again.',
        TEXT_EXTRACTION_FAILED: "We couldn't read the CV. Please check that the file is valid and try again.",
        TEXT_EXTRACTION_EMPTY: "We couldn't find readable text in this CV. If it is scanned, automatic import may not be available.",
        RESUME_IMPORT_FAILED: "We couldn't import this CV right now. Please try again.",
        RESUME_IMPORT_RATE_LIMITED: 'Too many import attempts. Please wait a few minutes before trying again.',
      };

      setCvImportStatus('idle');
      showNotification({
        title: 'CV import failed',
        message: messages[result.error.code ?? ''] ?? "We couldn't import this CV right now. Please try again.",
        tone: 'error',
      });
      return;
    }

    const imported = result.data.data.cv;
    const importedExperience = Array.isArray(imported.experience) ? imported.experience.filter(Boolean).map((item) => ({ ...item, id: item.id || createId('experience') })) : [];
    const importedEducation = Array.isArray(imported.education) ? imported.education.filter(Boolean).map((item) => ({ ...item, id: item.id || createId('education') })) : [];
    const importedCertifications = Array.isArray(imported.certifications) ? imported.certifications.filter(Boolean).map((item) => ({ ...item, id: item.id || createId('certification') })) : [];
    const importedLanguages = Array.isArray(imported.languages) ? imported.languages.filter(Boolean).map((item) => ({ ...item, id: item.id || createId('language') })) : [];
    const importedProjects = Array.isArray(imported.projects) ? imported.projects.filter(Boolean).map((item) => ({ ...item, id: item.id || createId('project') })) : [];
    const importedSkills = Array.isArray(imported.skills) ? [...new Set(imported.skills.map((skill) => skill.trim()).filter(Boolean))] : [];

    setImportedCvData(imported);
    setSelectedImportEntries({
      experience: importedExperience.map((item) => item.id),
      education: importedEducation.map((item) => item.id),
      skills: importedSkills,
      certifications: importedCertifications.map((item) => item.id),
      languages: importedLanguages.map((item) => item.id),
      projects: importedProjects.map((item) => item.id),
    });
    setReplaceImportSections({
      experience: false, education: false, skills: false, certifications: false, languages: false, projects: false,
    });
    setUseImportedScalar({
      fullName: !profile.personalInfo.fullName.trim(),
      professionalTitle: !profile.personalInfo.title.trim(),
      location: !profile.personalInfo.location.trim() && !imported.city?.includes(','),
      bio: !profile.personalInfo.summary.trim(),
      linkedinUrl: !profile.personalInfo.linkedin.trim(),
      website: !profile.personalInfo.website.trim(),
      country: !onboardingLocation.country.trim(),
      state: !onboardingLocation.state.trim(),
      city: !onboardingLocation.city.trim() && !imported.city?.includes(','),
    });
    setCvImportWarnings(result.data.data.warnings ?? []);
    setCvImportSourceFormat(result.data.data.source.format ?? null);
    setCvImportExtraction(result.data.data.extraction);
    setCvImportConfidence(result.data.data.confidence);
    setCvImportStatus('review');
    setCvWorkflowMode('import-review');
  };

  const handleImportCv = () => {
    if (!token || !resumeUrl || cvImportStatus === 'processing') return;
    setWorkflowBeforeImport(cvWorkflowMode);
    if (hasUnsavedProfileEdits) {
      setIsImportConfirmationOpen(true);
      return;
    }
    void startCvImport();
  };

  const cancelCvImportReview = () => {
    setImportedCvData(null);
    setCvImportWarnings([]);
    setCvImportSourceFormat(null);
    setCvImportExtraction(null);
    setCvImportConfidence(null);
    setCvImportStatus('idle');
    setCvWorkflowMode(workflowBeforeImport);
  };

  const applyReviewedCvImport = () => {
    if (!importedCvData) return;
    const importedLocation = [importedCvData.city, importedCvData.state, importedCvData.country]
      .map((part) => part?.trim() || '')
      .filter(Boolean)
      .join(', ');
    const chooseImported = (key: string, existing: string, imported: string | null) => {
      const requiresExplicitChoice = (key === 'city' || key === 'location') && Boolean(imported?.includes(','));
      return imported?.trim() && (useImportedScalar[key] || (!existing.trim() && !requiresExplicitChoice))
        ? imported.trim()
        : existing;
    };
    const selected = <T extends { id: string }>(key: Exclude<ImportListKey, 'skills'>, imported: T[], existing: T[]) => {
      const choices = imported.filter((item) => selectedImportEntries[key].includes(item.id));
      return replaceImportSections[key] ? choices : [...existing, ...choices];
    };

    setProfile((current) => ({
      ...current,
      personalInfo: {
        ...current.personalInfo,
        fullName: chooseImported('fullName', current.personalInfo.fullName, importedCvData.fullName),
        title: chooseImported('professionalTitle', current.personalInfo.title, importedCvData.professionalTitle),
        location: chooseImported('location', current.personalInfo.location, importedLocation),
        summary: chooseImported('bio', current.personalInfo.summary, importedCvData.bio),
        linkedin: chooseImported('linkedinUrl', current.personalInfo.linkedin, importedCvData.linkedinUrl),
        website: chooseImported('website', current.personalInfo.website, importedCvData.website),
      },
      experience: selected('experience', importedCvData.experience ?? [], current.experience),
      education: selected('education', importedCvData.education ?? [], current.education),
      skills: replaceImportSections.skills
        ? importedCvData.skills?.filter((skill) => selectedImportEntries.skills.includes(skill)) ?? []
        : [...new Set([...current.skills, ...(importedCvData.skills ?? []).filter((skill) => selectedImportEntries.skills.includes(skill))])],
      certifications: selected('certifications', importedCvData.certifications ?? [], current.certifications),
      languages: selected('languages', importedCvData.languages ?? [], current.languages),
      projects: selected('projects', importedCvData.projects ?? [], current.projects),
    }));
    setOnboardingLocation((current) => ({
      country: chooseImported('country', current.country, importedCvData.country),
      state: chooseImported('state', current.state, importedCvData.state),
      city: chooseImported('city', current.city, importedCvData.city),
    }));
    setCvImportStatus('editing-imported');
    setCvWorkflowMode('imported');
    setActiveStep('personal');
    showNotification({
      title: 'Reviewed information added to your CV draft',
      message: 'Nothing has been saved yet. Review and edit the builder fields, then use Save to persist your changes.',
      tone: 'success',
    });
  };

  const handleEditCvContent = () => {
    if (cvImportStatus === 'review') {
      setCvImportStatus('editing-imported');
      setCvWorkflowMode('imported');
    }
    setActiveStep('personal');
    document.getElementById('seeker-profile-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCvFileUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const supportedTypes = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
    const supportedExtension = /\.(pdf|doc|docx)$/i.test(file.name);
    if (!supportedTypes.includes(file.type) && !supportedExtension) {
      showNotification({
        title: 'Unsupported file type',
        message: 'Please upload a PDF, DOC, or DOCX file for your CV.',
        tone: 'error',
      });
      event.target.value = '';
      return;
    }

    setUploadedCvFile(file);
    setUploadedCvName(file.name);
    setCvWorkflowMode('uploaded');
    setCvImportStatus('idle');
    setImportedCvData(null);
    setCvImportWarnings([]);
    setCvImportSourceFormat(null);
    setCvImportExtraction(null);
    setCvImportConfidence(null);
    showNotification({
      title: 'CV file selected',
      message: `${file.name} is ready to upload with your profile.`,
      tone: 'success',
    });
  };

  const handleProfilePictureSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      showNotification({ title: 'Invalid profile picture', message: 'Choose a JPEG, PNG, or WebP image under 10 MB.', tone: 'error' });
      event.target.value = '';
      return;
    }

    if (localProfilePicture?.url.startsWith('blob:')) {
      URL.revokeObjectURL(localProfilePicture.url);
    }

    const previewUrl = URL.createObjectURL(file);
    setProfilePictureFile(file);
    if (user?.id) setLocalProfilePicture({ ownerId: user.id, url: previewUrl });

    if (token) {
      setIsUploadingFile(true);
      const result = await uploadSeekerProfilePicture(file, token);
      setIsUploadingFile(false);
      if (result.ok) {
        setProfilePictureReference(result.data.data.profilePictureUrl && user?.id
          ? { ownerId: user.id, url: result.data.data.profilePictureUrl }
          : null);
        setProfilePictureBlob(null);
        setProfilePictureReloadKey((current) => current + 1);
        setProfilePictureFile(null);
        setLocalProfilePicture(null);
        window.dispatchEvent(new Event(PROFILE_IMAGE_UPDATED_EVENT));
        showNotification({ title: 'Profile picture updated', message: 'Your profile picture has been uploaded.', tone: 'success' });
      } else {
        setLocalProfilePicture(null);
        showNotification({ title: 'Upload failed', message: result.error.message, tone: 'error' });
      }
    }
    event.target.value = '';
  };

  const handleRemoveProfilePicture = async () => {
    if (!token || isUploadingFile) return;
    setIsUploadingFile(true);
    const result = await deleteSeekerProfilePicture(token);
    setIsUploadingFile(false);
    if (result.ok) {
      setProfilePictureReference(null);
      setProfilePictureBlob(null);
      setProfilePictureFile(null);
      setLocalProfilePicture(null);
      window.dispatchEvent(new Event(PROFILE_IMAGE_UPDATED_EVENT));
      showNotification({ title: 'Profile picture removed', message: 'Your profile picture has been removed.', tone: 'success' });
    } else showNotification({ title: 'Remove failed', message: result.error.message, tone: 'error' });
  };
  const displayProfilePictureUrl = getUserScopedImageUrl(localProfilePicture, user?.id)
    ?? getUserScopedImageUrl(profilePictureBlob, user?.id);
  const hasProfilePicture = Boolean(
    getUserScopedImageUrl(localProfilePicture, user?.id)
    || profilePictureUrl,
  );

  const handleUploadResume = async () => {
    if (!token || !uploadedCvFile || isUploadingFile) return;
    setIsUploadingFile(true);
    const result = await uploadSeekerResume(uploadedCvFile, token);
    setIsUploadingFile(false);
    if (result.ok) {
      setResumeUrl(result.data.data.resumeUrl ?? null);
      setUploadedCvFile(null);
      setCvWorkflowMode('uploaded');
      setCvImportStatus('idle');
      setImportedCvData(null);
      setCvImportWarnings([]);
      setCvImportSourceFormat(null);
      setCvImportExtraction(null);
      setCvImportConfidence(null);
      showNotification({ title: 'Resume uploaded', message: 'Your resume is now attached to your profile.', tone: 'success' });
    } else showNotification({ title: 'Upload failed', message: result.error.message, tone: 'error' });
  };

  const handleRemoveResume = async () => {
    if (!token || isUploadingFile) return;
    setIsUploadingFile(true);
    const result = await deleteSeekerResume(token);
    setIsUploadingFile(false);
    if (result.ok) {
      setResumeUrl(null);
      setUploadedCvName('');
      setCvWorkflowMode('template');
      setCvImportStatus('idle');
      setImportedCvData(null);
      setCvImportWarnings([]);
      setCvImportSourceFormat(null);
      setCvImportExtraction(null);
      setCvImportConfidence(null);
      showNotification({ title: 'Resume removed', message: 'Your uploaded resume has been removed.', tone: 'success' });
    } else showNotification({ title: 'Remove failed', message: result.error.message, tone: 'error' });
  };

  const openCvDownloadModal = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isDownloadingCvRef.current) return;
    cvDownloadTriggerRef.current = event.currentTarget;
    setCvExportFormat('pdf');
    setCvExportContent('selected');
    setCvExportSections(getAvailableCvExportSections(fullCvExportData));
    setCvExportError('');
    setIsCvDownloadModalOpen(true);
  };

  const closeCvDownloadModal = () => {
    if (isDownloadingCvRef.current) return;
    setCvExportError('');
    setIsCvDownloadModalOpen(false);
  };

  const handleDownloadCv = async () => {
    if (isDownloadingCvRef.current) return;
    isDownloadingCvRef.current = true;
    setIsDownloadingCv(true);
    setCvExportError('');
    try {
      const { downloadCVAsDOCX, downloadCVAsPDF, downloadCVAsText } = await import('../../utils/cvDownloadUtils');
      const fileName = profile.personalInfo.fullName || 'profile';
      if (cvExportFormat === 'pdf') {
        await downloadCVAsPDF('cv-download-export-container', fileName);
      } else {
        const data = cvExportContent === 'selected' ? selectedCvExportData : fullCvExportData;
        if (cvExportFormat === 'docx') await downloadCVAsDOCX(data, renderedTemplate, fileName);
        else downloadCVAsText(data, fileName);
      }
      setIsCvDownloadModalOpen(false);
    } catch (error) {
      console.error('Failed to download CV:', error);
      setCvExportError(error instanceof Error && error.message
        ? error.message
        : 'We could not create your CV file. Please try again.');
    } finally {
      isDownloadingCvRef.current = false;
      setIsDownloadingCv(false);
    }
  };

  const importReviewLists: Array<{
    key: ImportListKey;
    title: string;
    incoming: Array<{ id: string; label: string }>;
    existing: string[];
  }> = importedCvData ? [
    {
      key: 'experience',
      title: 'Experience',
      incoming: (importedCvData.experience ?? []).map((item) => ({ id: item.id, label: [[item.jobTitle, item.company].filter(Boolean).join(' at '), [item.startDate, item.endDate].filter(Boolean).join(' - ')].filter(Boolean).join(' — ') + (!item.jobTitle || !item.company || !item.startDate || (!item.endDate && item.currentlyWorking !== true) ? ' — Needs review: incomplete or uncertain dates/details' : '') || 'Incomplete experience entry' })),
      existing: profile.experience.map((item) => [item.jobTitle, item.company, item.startDate, item.endDate].filter(Boolean).join(' — ') || 'Incomplete experience entry'),
    },
    {
      key: 'education',
      title: 'Education',
      incoming: (importedCvData.education ?? []).map((item) => ({ id: item.id, label: [item.degree, item.school, item.year, item.details].filter(Boolean).join(' — ') + (!item.degree || !item.school || !item.year ? ' — Needs review: incomplete details' : '') || 'Incomplete education entry' })),
      existing: profile.education.map((item) => [item.degree, item.school, item.year, item.details].filter(Boolean).join(' — ') || 'Incomplete education entry'),
    },
    {
      key: 'skills',
      title: 'Skills',
      incoming: (importedCvData.skills ?? []).map((item) => ({ id: item, label: item })),
      existing: profile.skills,
    },
    {
      key: 'certifications',
      title: 'Qualifications',
      incoming: (importedCvData.certifications ?? []).map((item) => ({ id: item.id, label: [item.name, item.issuer].filter(Boolean).join(' — ') + (!item.name || !item.issuer ? ' — Needs review: incomplete details' : '') || 'Incomplete qualification entry' })),
      existing: profile.certifications.map((item) => [item.name, item.issuer].filter(Boolean).join(' — ') || 'Incomplete qualification entry'),
    },
    {
      key: 'languages',
      title: 'Languages',
      incoming: (importedCvData.languages ?? []).map((item) => ({ id: item.id, label: [item.name, item.proficiency].filter(Boolean).join(' — ') + (!item.proficiency ? ' — Needs review: proficiency not extracted' : '') || 'Incomplete language entry' })),
      existing: profile.languages.map((item) => [item.name, item.proficiency].filter(Boolean).join(' — ') || 'Incomplete language entry'),
    },
    {
      key: 'projects',
      title: 'Projects',
      incoming: (importedCvData.projects ?? []).map((item) => ({ id: item.id, label: [item.name, item.description, item.technologies.join(', ')].filter(Boolean).join(' — ') + (!item.name ? ' — Needs review: project name missing' : '') || 'Incomplete project entry' })),
      existing: profile.projects.map((item) => [item.name, item.description, item.technologies.join(', ')].filter(Boolean).join(' — ') || 'Incomplete project entry'),
    },
  ] : [];

  const renderImportScalar = (
    key: string,
    label: string,
    existing: string,
    value: string | null,
    onChange: (value: string) => void,
    multiline = false,
  ) => (
    <div className="seeker-cv-import-review__scalar" key={key}>
      <label htmlFor={`import-review-${key}`}>{label}</label>
      <small>Existing: {existing.trim() || 'No saved value'}</small>
      {multiline
        ? <textarea id={`import-review-${key}`} value={value ?? ''} onChange={(event) => onChange(event.target.value)} rows={3} />
        : <input id={`import-review-${key}`} type={key === 'website' || key === 'linkedinUrl' ? 'url' : 'text'} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />}
      {Boolean(value?.trim() && (existing.trim() || key === 'city' || key === 'location')) && (
        <label className="seeker-profile-check">
          <input
            type="checkbox"
            checked={Boolean(useImportedScalar[key])}
            onChange={(event) => setUseImportedScalar((current) => ({ ...current, [key]: event.target.checked }))}
          />
          <span>{existing.trim() ? 'Use imported value instead of existing value' : key === 'city' ? 'Use this extracted value (confirm it is a city)' : 'Use this unstructured extracted location'}</span>
        </label>
      )}
    </div>
  );

  const updateImportedEntry = <K extends keyof ImportedEntryByKey>(
    key: K,
    id: string,
    patch: Partial<ImportedEntryByKey[K]>,
  ) => {
    setImportedCvData((current) => {
      if (!current) return current;
      const entries = current[key] ?? [];
      const updated = entries.map((entry) => entry.id === id ? { ...entry, ...patch } : entry);
      return { ...current, [key]: updated } as ImportedCvData;
    });
  };

  const renderImportEntryEditor = (key: Exclude<ImportListKey, 'skills'>, id: string) => {
    if (!importedCvData) return null;
    if (key === 'experience') {
      const item = importedCvData.experience?.find((entry) => entry.id === id);
      if (!item) return null;
      return <details className="seeker-cv-import-review__entry-editor"><summary>Edit extracted fields</summary>
        <label>Job title<input value={item.jobTitle} onChange={(event) => updateImportedEntry('experience', id, { jobTitle: event.target.value })} /></label>
        <label>Company<input value={item.company} onChange={(event) => updateImportedEntry('experience', id, { company: event.target.value })} /></label>
        <label>Start date<input value={item.startDate} onChange={(event) => updateImportedEntry('experience', id, { startDate: event.target.value })} /></label>
        <label>End date<input value={item.endDate} onChange={(event) => updateImportedEntry('experience', id, { endDate: event.target.value })} /></label>
        <label>Currently working<select value={item.currentlyWorking === null ? '' : String(item.currentlyWorking)} onChange={(event) => updateImportedEntry('experience', id, { currentlyWorking: event.target.value === '' ? null : event.target.value === 'true' })}><option value="">Unconfirmed</option><option value="true">Yes</option><option value="false">No</option></select></label>
        <label>Description<textarea value={item.description} onChange={(event) => updateImportedEntry('experience', id, { description: event.target.value })} /></label>
      </details>;
    }
    if (key === 'education') {
      const item = importedCvData.education?.find((entry) => entry.id === id);
      if (!item) return null;
      return <details className="seeker-cv-import-review__entry-editor"><summary>Edit extracted fields</summary>
        <label>Degree<input value={item.degree} onChange={(event) => updateImportedEntry('education', id, { degree: event.target.value })} /></label>
        <label>School<input value={item.school} onChange={(event) => updateImportedEntry('education', id, { school: event.target.value })} /></label>
        <label>Year<input value={item.year} onChange={(event) => updateImportedEntry('education', id, { year: event.target.value })} /></label>
        <label>Details<textarea value={item.details ?? ''} onChange={(event) => updateImportedEntry('education', id, { details: event.target.value })} /></label>
      </details>;
    }
    if (key === 'certifications') {
      const item = importedCvData.certifications?.find((entry) => entry.id === id);
      if (!item) return null;
      return <details className="seeker-cv-import-review__entry-editor"><summary>Edit extracted fields</summary>
        <label>Name<input value={item.name} onChange={(event) => updateImportedEntry('certifications', id, { name: event.target.value })} /></label>
        <label>Issuer<input value={item.issuer} onChange={(event) => updateImportedEntry('certifications', id, { issuer: event.target.value })} /></label>
      </details>;
    }
    if (key === 'languages') {
      const item = importedCvData.languages?.find((entry) => entry.id === id);
      if (!item) return null;
      return <details className="seeker-cv-import-review__entry-editor"><summary>Edit extracted fields</summary>
        <label>Language<input value={item.name} onChange={(event) => updateImportedEntry('languages', id, { name: event.target.value })} /></label>
        <label>Proficiency<select value={item.proficiency} onChange={(event) => updateImportedEntry('languages', id, { proficiency: event.target.value })}><option value="">Unconfirmed</option>{['Basic', 'Conversational', 'Professional', 'Fluent', 'Native'].map((level) => <option key={level}>{level}</option>)}{item.proficiency && !['Basic', 'Conversational', 'Professional', 'Fluent', 'Native'].includes(item.proficiency) && <option value={item.proficiency}>{item.proficiency} (unrecognized)</option>}</select></label>
      </details>;
    }
    const item = importedCvData.projects?.find((entry) => entry.id === id);
    if (!item) return null;
    return <details className="seeker-cv-import-review__entry-editor"><summary>Edit extracted fields</summary>
      <label>Project name<input value={item.name} onChange={(event) => updateImportedEntry('projects', id, { name: event.target.value })} /></label>
      <label>Description<textarea value={item.description} onChange={(event) => updateImportedEntry('projects', id, { description: event.target.value })} /></label>
      <label>Technologies<input value={item.technologies.join(', ')} onChange={(event) => updateImportedEntry('projects', id, { technologies: event.target.value.split(',').map((value) => value.trim()).filter(Boolean) })} /></label>
      <label>Project URL<input value={item.projectUrl} onChange={(event) => updateImportedEntry('projects', id, { projectUrl: event.target.value })} /></label>
      <label>GitHub URL<input value={item.githubUrl} onChange={(event) => updateImportedEntry('projects', id, { githubUrl: event.target.value })} /></label>
      <label>Start date<input value={item.startDate} onChange={(event) => updateImportedEntry('projects', id, { startDate: event.target.value })} /></label>
      <label>End date<input value={item.endDate} onChange={(event) => updateImportedEntry('projects', id, { endDate: event.target.value })} /></label>
    </details>;
  };

  return (
    <div className={`seeker-profile-page seeker-profile-page--${mode}`}>
      <section className="seeker-profile-hero">
        <div className="seeker-profile-hero__top">
          <div className="seeker-profile-hero__copy">
            <span className="seeker-cv-summary__eyebrow">LeamJobs career workspace</span>
            <h1>{mode === 'cv' ? 'My CV' : 'Profile Settings'}</h1>
            <p>{mode === 'cv'
              ? 'Build, review, and export a CV using your saved profile information.'
              : 'Manage the personal and professional information employers see on your profile.'}</p>
          </div>
          <div className="seeker-profile-hero__actions">
            {mode === 'cv' ? (
              <button type="button" className="seeker-profile-save-button" onClick={() => void handleUpdateProfile()} disabled={isSaving || isUploadingFile} aria-busy={isSaving || isUploadingFile}>
                {isSaving || isUploadingFile ? <span className="leamjobs-spinner" aria-hidden="true" /> : <FaRegSave />}
                {isUploadingFile ? 'Uploading...' : isSaving ? 'Saving...' : 'Save CV'}
              </button>
            ) : (
              <button type="button" className="seeker-profile-save-button" onClick={() => void handleSaveSettings()} disabled={isSettingsSaving || isSaving} aria-busy={isSettingsSaving}>
                {isSettingsSaving ? <span className="leamjobs-spinner" aria-hidden="true" /> : <FaRegSave />}
                {isSettingsSaving ? 'Saving settings...' : 'Save settings'}
              </button>
            )}
          </div>
        </div>
        <nav className="seeker-profile-tabs" aria-label="Profile workspace">
          <Link to="/seeker/cv" aria-current={mode === 'cv' ? 'page' : undefined} className={mode === 'cv' ? 'seeker-profile-tabs__link seeker-profile-tabs__link--active' : 'seeker-profile-tabs__link'}>
            My CV
          </Link>
          <Link to="/seeker/profile" aria-current={mode === 'settings' ? 'page' : undefined} className={mode === 'settings' ? 'seeker-profile-tabs__link seeker-profile-tabs__link--active' : 'seeker-profile-tabs__link'}>
            Profile Settings
          </Link>
        </nav>
      </section>

      <main className="seeker-profile-content">
        {isLoadingProfile ? (
          <div className="seeker-profile-skeleton" role="status" aria-live="polite" aria-label="Loading your profile">
            <span className="sr-only">Loading your profile</span>
            <section className="seeker-card seeker-profile-skeleton__summary" aria-hidden="true">
              <span className="leamjobs-skeleton-circle seeker-profile-skeleton__avatar" />
              <div className="seeker-profile-skeleton__lines">
                <span className="leamjobs-skeleton-line" style={{ width: '40%', height: '1.2rem' }} />
                <span className="leamjobs-skeleton-line" style={{ width: '75%' }} />
                <span className="leamjobs-skeleton-line" style={{ width: '55%' }} />
              </div>
            </section>
            <section className="seeker-card leamjobs-skeleton-block seeker-profile-skeleton__block" aria-hidden="true" />
            <div className="seeker-profile-skeleton__grid" aria-hidden="true">
              <div className="seeker-card leamjobs-skeleton-block seeker-profile-skeleton__card" />
              <div className="seeker-card leamjobs-skeleton-block seeker-profile-skeleton__card" />
              <div className="seeker-card leamjobs-skeleton-block seeker-profile-skeleton__card" />
              <div className="seeker-card leamjobs-skeleton-block seeker-profile-skeleton__card" />
            </div>
          </div>
        ) : profileError ? (
          <section className="seeker-card">
            <div className="seeker-cv-summary__content" style={{ textAlign: 'center', padding: '3rem', color: '#d32f2f' }}>
              <strong style={{ fontSize: '1.1rem' }}>Unable to load profile</strong>
              <p style={{ marginTop: '0.5rem', color: '#666' }}>{profileError}</p>
            </div>
          </section>
        ) : mode === 'settings' ? (
          <div className="seeker-settings-layout">
            <section className="seeker-card seeker-settings-summary" aria-labelledby="seeker-settings-summary-title">
              <div className="seeker-settings-summary__identity">
                <div className="seeker-settings-summary__avatar">
                  {displayProfilePictureUrl
                    ? <img src={displayProfilePictureUrl} alt="" />
                    : <span aria-hidden="true">{profile.personalInfo.fullName.split(/\s+/).filter(Boolean).map((part) => part[0]).join('').slice(0, 2).toUpperCase() || 'ME'}</span>}
                </div>
                <div>
                  <span className="seeker-cv-summary__eyebrow">Your profile</span>
                  <h2 id="seeker-settings-summary-title">{profile.personalInfo.fullName || 'Complete your profile'}</h2>
                  <p>{[profile.personalInfo.title, [onboardingLocation.city, onboardingLocation.state, onboardingLocation.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'Add a professional title and location to help employers understand your background.'}</p>
                </div>
              </div>
              <div className="seeker-settings-photo-actions">
                <span className="seeker-settings-photo-actions__label">Profile photo</span>
                <label className="seeker-profile-upload-button" aria-busy={isUploadingFile}>
                  {isUploadingFile ? <span className="leamjobs-spinner leamjobs-spinner--accent" aria-hidden="true" /> : null}
                  {isUploadingFile ? 'Uploading...' : 'Upload photo'}
                  <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleProfilePictureSelect} disabled={isUploadingFile} />
                </label>
                {hasProfilePicture && <button type="button" className="seeker-profile-remove-button" onClick={handleRemoveProfilePicture} disabled={isUploadingFile}>Remove picture</button>}
              </div>
            </section>

            <section className="seeker-card seeker-settings-card" aria-labelledby="seeker-personal-info-title">
              <div className="seeker-editor-card__heading">
                <div>
                  <span className="seeker-cv-summary__eyebrow">Profile</span>
                  <h2 id="seeker-personal-info-title">Personal information</h2>
                  <p>Your name, professional title, and location also appear in your CV and employer-facing profile.</p>
                </div>
              </div>
              <form className="seeker-profile-form" onSubmit={(event) => event.preventDefault()}>
                <label htmlFor="profile-full-name-field">
                  <span>Full name</span>
                  <input id="profile-full-name-field" type="text" autoComplete="name" value={profile.personalInfo.fullName} onChange={(event) => updatePersonalInfo('fullName', event.target.value)} />
                </label>
                <label htmlFor="profile-title-field">
                  <span>Professional title</span>
                  <input id="profile-title-field" type="text" value={profile.personalInfo.title} onChange={(event) => updatePersonalInfo('title', event.target.value)} />
                </label>
                <div className="seeker-profile-form__split">
                  <label htmlFor="settings-country-field">
                    <span>Country</span>
                    <input id="settings-country-field" type="text" autoComplete="country-name" value={onboardingLocation.country} onChange={(event) => {
                      const country = event.target.value;
                      setOnboardingLocation((current) => ({ ...current, country }));
                      updatePersonalInfo('location', [onboardingLocation.city, onboardingLocation.state, country].filter(Boolean).join(', '));
                    }} />
                  </label>
                  <label htmlFor="settings-state-field">
                    <span>State or region</span>
                    <input id="settings-state-field" type="text" autoComplete="address-level1" value={onboardingLocation.state} onChange={(event) => {
                      const state = event.target.value;
                      setOnboardingLocation((current) => ({ ...current, state }));
                      updatePersonalInfo('location', [onboardingLocation.city, state, onboardingLocation.country].filter(Boolean).join(', '));
                    }} />
                  </label>
                </div>
                <label htmlFor="settings-city-field">
                  <span>City</span>
                  <input id="settings-city-field" type="text" autoComplete="address-level2" value={onboardingLocation.city} onChange={(event) => {
                    const city = event.target.value;
                    setOnboardingLocation((current) => ({ ...current, city }));
                    updatePersonalInfo('location', [city, onboardingLocation.state, onboardingLocation.country].filter(Boolean).join(', '));
                  }} />
                </label>
                <fieldset className="seeker-availability-control">
                  <legend>Availability</legend>
                  <label className={availabilityControlsLocked ? 'seeker-availability-choice--locked' : ''}><input type="radio" name="seeker-availability" value="AVAILABLE_NOW" checked={profile.availability === 'AVAILABLE_NOW'} disabled={availabilityControlsLocked} onChange={() => setProfile((current) => ({ ...current, availability: 'AVAILABLE_NOW' }))} /><span>Available now</span></label>
                  <label className={availabilityControlsLocked ? 'seeker-availability-choice--locked' : ''}><input type="radio" name="seeker-availability" value="AVAILABLE_SOON" checked={profile.availability === 'AVAILABLE_SOON'} disabled={availabilityControlsLocked} onChange={() => setProfile((current) => ({ ...current, availability: 'AVAILABLE_SOON' }))} /><span>Available soon</span></label>
                  <label><input type="radio" name="seeker-availability" value="NOT_AVAILABLE" checked={profile.availability === 'NOT_AVAILABLE'} onChange={() => setProfile((current) => ({ ...current, availability: 'NOT_AVAILABLE' }))} /><span>Not currently available</span></label>
                  {subscriptionStateResolved && !hasPaidAvailabilityAccess ? (
                    <div className="seeker-availability-control__notice" role="status">
                      {!profile.availabilityIntroStartedAt ? (
                        <p>Your Basic plan includes one 10-day availability introduction. The countdown begins the first time you activate availability.</p>
                      ) : availabilityAllowanceExpired ? (
                        <>
                          <p>Your 10-day Basic availability allowance has ended. Upgrade to Professional or Premium to use availability again.</p>
                          <button type="button" onClick={() => openUpgradePrompt('SEEKER_AVAILABILITY', 'Availability controls', 'PROFESSIONAL')}>View upgrade options</button>
                        </>
                      ) : (
                        <p>
                          {availabilityDaysRemaining} {availabilityDaysRemaining === 1 ? 'day' : 'days'} remain in your one-time Basic availability introduction
                          {profile.availabilityIntroExpiresAt ? ` (ends ${formatSubscriptionDate(profile.availabilityIntroExpiresAt)}).` : '.'}
                        </p>
                      )}
                    </div>
                  ) : null}
                </fieldset>
              </form>
            </section>

            <section className="seeker-card seeker-settings-card" aria-labelledby="seeker-account-info-title">
              <div className="seeker-editor-card__heading">
                <div>
                  <span className="seeker-cv-summary__eyebrow">Account</span>
                  <h2 id="seeker-account-info-title">Account information</h2>
                  <p>Your email is read-only. Add or update your phone number here; it may be shared with employers when you apply.</p>
                </div>
              </div>
              <dl className="seeker-settings-account-fields">
                <div><dt>Email address</dt><dd>{profile.personalInfo.email || 'Not available'}</dd></div>
                <div>
                  <dt><label htmlFor="settings-phone-field">Phone number</label></dt>
                  <dd>
                    <input
                      id="settings-phone-field"
                      className="seeker-settings-phone-input"
                      type="tel"
                      autoComplete="tel"
                      maxLength={40}
                      value={profile.personalInfo.phone}
                      onChange={(event) => updatePersonalInfo('phone', event.target.value)}
                      aria-describedby="settings-phone-help"
                    />
                    <small id="settings-phone-help">Optional. Maximum 40 characters.</small>
                  </dd>
                </div>
              </dl>
            </section>

            <section className="seeker-card seeker-settings-card" aria-labelledby="seeker-professional-info-title">
              <div className="seeker-editor-card__heading">
                <div>
                  <span className="seeker-cv-summary__eyebrow">Professional profile</span>
                  <h2 id="seeker-professional-info-title">Skills</h2>
                  <p>Skills are shared with your CV and are edited in the My CV workspace.</p>
                </div>
                <Link className="seeker-profile-account-card__action" to="/seeker/cv">Edit skills in My CV</Link>
              </div>
              {profile.skills.length > 0
                ? <div className="seeker-profile-tags">{profile.skills.map((skill, index) => <span key={`${skill}-${index}`}>{skill}</span>)}</div>
                : <p className="seeker-settings-empty">No skills added yet. Add skills in My CV to complete your profile.</p>}
            </section>

            <section className="seeker-card seeker-settings-card" aria-labelledby="seeker-subscription-title">
              <div className="seeker-editor-card__heading seeker-settings-subscription__heading">
                <div>
                  <span className="seeker-cv-summary__eyebrow">Subscription</span>
                  <h2 id="seeker-subscription-title">{!isSubscriptionLoading && !subscriptionError ? currentPlan.name : 'Subscription details'}</h2>
                  {!isSubscriptionLoading && !subscriptionError ? (
                    <p>{currentPlan.description}</p>
                  ) : null}
                </div>
              </div>
              {isSubscriptionLoading ? <p className="seeker-settings-empty" role="status">Loading subscription details…</p> : null}
              {!isSubscriptionLoading && subscriptionError ? <p className="seeker-settings-subscription__error" role="alert">{subscriptionError}</p> : null}
              {!isSubscriptionLoading && !subscriptionError ? (
                <>
                  <dl className="seeker-settings-subscription__details">
                    <div><dt>Status</dt><dd><span className="seeker-subscription-status">{subscriptionStatus}</span></dd></div>
                    {subscriptionPrice ? <div><dt>Plan price</dt><dd>{subscriptionPrice}{currentPlan.billingInterval ? ` / ${currentPlan.billingInterval.toLowerCase()}` : ''}</dd></div> : null}
                    {subscriptionRenewalDate ? <div><dt>Renewal / expiry</dt><dd>{subscriptionRenewalDate}</dd></div> : null}
                  </dl>
                  {currentPlan.benefits.length > 0 ? (
                    <div className="seeker-settings-subscription__benefits">
                      <h3>Plan benefits</h3>
                      <ul>{currentPlan.benefits.map((benefit) => <li key={benefit}>{benefit}</li>)}</ul>
                    </div>
                  ) : null}
                  {trial ? <p className="seeker-settings-subscription__status">Trial active{trialEndDate ? ` until ${trialEndDate}` : ''}.</p> : null}
                </>
              ) : null}
              <div className="seeker-settings-subscription__actions">
                {!isSubscriptionLoading && !subscriptionError && trialOffer.available ? (
                  <button type="button" className="seeker-profile-account-card__action" onClick={() => void handleStartTrial()} disabled={isStartingTrial} aria-busy={isStartingTrial}>
                    {isStartingTrial ? 'Starting trial...' : `Start ${trialOffer.durationDays}-day free trial`}
                  </button>
                ) : null}
                <Link className="seeker-profile-account-card__action" to="/seeker/subscription">Subscribe for This Plan</Link>
              </div>
            </section>
          </div>
        ) : (
          <>
            <section className="seeker-cv-summary seeker-card">
              <div className="seeker-cv-summary__content">
                <span className="seeker-cv-summary__eyebrow">{TEMPLATES.find((template) => template.style === renderedTemplate)?.name ?? 'CV overview'}</span>
                <h2>{profile.personalInfo.fullName || 'Your Profile'}</h2>
                <p>{profile.personalInfo.summary || 'Add a professional summary to your profile.'}</p>
                <div className="seeker-cv-progress">
                  <div>
                    <strong>{completionScore}% complete</strong>
                    <span>{profileSectionUpdateText}</span>
                  </div>
                  <span className="seeker-cv-progress__bar"><i style={{ width: `${completionScore}%` }} /></span>
                </div>
                <div className="seeker-cv-summary__actions">
                  <button type="button" onClick={() => document.getElementById('cv-preview-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><FaEye /> Preview</button>
                  <button type="button" onClick={openCvDownloadModal} disabled={isDownloadingCv} aria-busy={isDownloadingCv}><FaDownload /> Download CV</button>
                </div>
              </div>
            </section>

            <section className="seeker-card seeker-cv-setup">
              <div className="seeker-cv-setup__content">
                <div>
                  <span className="seeker-cv-summary__eyebrow">CV Setup</span>
                  <h2>Step {currentStepIndex + 1} of {steps.length}</h2>
                  <p>{currentStep.description}</p>
                </div>
                <div className="seeker-cv-progress">
                  <div>
                    <strong>{completionScore}% complete</strong>
                    <span>{completionMessage}</span>
                  </div>
                  <span className="seeker-cv-progress__bar"><i style={{ width: `${completionScore}%` }} /></span>
                </div>
              </div>
            </section>

            <section className="seeker-card seeker-cv-workspace">
              <div className="seeker-cv-workspace__heading">
                <div>
                  <span className="seeker-cv-summary__eyebrow">CV workspace</span>
                  <h2>How do you want to use your CV?</h2>
                  <p>Choose one path. Your structured CV information remains in the guided editor below.</p>
                </div>
              </div>

              <div className="seeker-cv-mode-grid" role="tablist" aria-label="Choose a CV starting point">
                <button type="button" role="tab" aria-selected={cvWorkflowMode === 'uploaded'} disabled={cvImportStatus === 'processing' || cvWorkflowMode === 'import-review'} className={cvWorkflowMode === 'uploaded' ? 'seeker-cv-mode-card seeker-cv-mode-card--active' : 'seeker-cv-mode-card'} onClick={() => setCvWorkflowMode('uploaded')}>
                  <FaUpload />
                  <strong>Import an existing CV</strong>
                  <span>Upload a CV or import the existing upload. Review extracted details before adding them to your builder draft.</span>
                </button>
                <button type="button" role="tab" aria-selected={cvWorkflowMode === 'template' || cvWorkflowMode === 'imported' || cvWorkflowMode === 'import-review'} disabled={cvImportStatus === 'processing' || cvWorkflowMode === 'import-review'} className={cvWorkflowMode === 'template' || cvWorkflowMode === 'imported' || cvWorkflowMode === 'import-review' ? 'seeker-cv-mode-card seeker-cv-mode-card--active' : 'seeker-cv-mode-card'} onClick={() => setCvWorkflowMode(importedCvData ? 'imported' : 'template')}>
                  <FaEdit />
                  <strong>Create or edit with the LeamJobs builder</strong>
                  <span>Open the guided editor with your existing profile information and choose a template.</span>
                </button>
              </div>

              {(cvWorkflowMode === 'uploaded' || uploadedCvFile) && <div className="seeker-cv-upload-box">
              <FaUpload />
              <strong>Your original uploaded CV</strong>
              <span>Keep your source document separate from your structured LeamJobs CV. Importing never replaces or removes this file.</span>
              <div className="seeker-cv-file-controls">
                <div className="seeker-cv-file-actions">
                  <label className="seeker-cv-upload-control">
                    Choose CV
                    <input type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={handleCvFileUpload} />
                  </label>
                  <button type="button" className="seeker-cv-upload-action" onClick={handleUploadResume} disabled={!uploadedCvFile || isUploadingFile} aria-busy={isUploadingFile}>
                    {isUploadingFile ? <span className="leamjobs-spinner" aria-hidden="true" /> : null}
                    {isUploadingFile ? 'Uploading...' : 'Upload CV'}
                  </button>
                  <button type="button" className="seeker-delete-button seeker-cv-remove-action" onClick={handleRemoveResume} disabled={!resumeUrl || isUploadingFile}>
                    Remove CV
                  </button>
                </div>
                {(uploadedCvFile || resumeUrl) && (
                  <div className="seeker-cv-file-meta" aria-live="polite">
                    <span className="seeker-cv-file-status"><FaCheck /> {uploadedCvName || 'Uploaded resume'}</span>
                    {uploadedCvFile && <small>Ready to upload</small>}
                  </div>
                )}
                {resumeUrl && !uploadedCvFile && (
                  <div className="seeker-cv-workflow-options">
                    <button type="button" className="seeker-cv-workflow-option seeker-cv-workflow-option--active" onClick={() => setCvWorkflowMode('uploaded')}>
                      <strong>Use uploaded CV</strong>
                      <span>Keep using your uploaded CV without converting it.</span>
                    </button>
                    <button type="button" className="seeker-cv-workflow-option" onClick={handleImportCv} disabled={!resumeUrl || cvImportStatus === 'processing'}>
                      <strong>{cvImportStatus === 'processing' ? 'Extracting CV information...' : 'Review and import into builder'}</strong>
                      <span>Extraction will open a review. Your current draft changes only after you confirm.</span>
                      {cvImportStatus === 'processing' && <small>Reading your uploaded CV...</small>}
                    </button>
                  </div>
                )}
              </div></div>}

              {cvWorkflowMode === 'import-review' && importedCvData && (
                <section className="seeker-card seeker-cv-import-review" aria-labelledby="cv-import-review-title">
                  <div className="seeker-editor-card__heading">
                    <div>
                      <span className="seeker-cv-summary__eyebrow">Review before applying</span>
                      <h2 id="cv-import-review-title">Review imported CV information</h2>
                      <p>Nothing has changed in your editor draft or saved profile. Edit imported scalar values, choose which entries to add, then confirm.</p>
                    </div>
                  </div>
                  <div className="seeker-cv-import-review__meta">
                    <span>Source: {cvImportSourceFormat?.toUpperCase() || 'uploaded document'}</span>
                    <span>{cvImportExtraction?.aiUsed ? 'AI-assisted extraction contributed data' : cvImportExtraction?.method === 'deterministic-fallback' ? 'Deterministic extraction used after AI fallback' : 'Deterministic extraction used'}</span>
                    <span>Overall extraction confidence: {cvImportConfidence === null ? 'Not provided' : `${Math.round(cvImportConfidence.overall * 100)}%`}</span>
                  </div>
                  {cvImportWarnings.length > 0 && (
                    <div className="seeker-cv-import-review__warnings" role="status">
                      <strong>Review these extraction notes</strong>
                      <ul>{cvImportWarnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul>
                    </div>
                  )}
                  {importedCvData.city?.includes(',') && (
                    <p className="seeker-cv-import-review__canonical" role="note">The source contains an unstructured location. It is not assumed to be a city; confirm or edit it before using it as a profile location.</p>
                  )}
                  <p className="seeker-cv-import-review__canonical">Account email and phone are read-only and will not be replaced. Imported contact values are not applied.</p>
                  <dl className="seeker-cv-import-review__contact">
                    <div><dt>Existing account email</dt><dd>{profile.personalInfo.email || 'Not available'}</dd><dt>Imported email (not applied)</dt><dd>{importedCvData.email || 'No email extracted'}</dd></div>
                    <div><dt>Existing account phone</dt><dd>{profile.personalInfo.phone || 'Not available'}</dd><dt>Imported phone (not applied)</dt><dd>{importedCvData.phone || 'No phone extracted'}</dd></div>
                  </dl>
                  <div className="seeker-cv-import-review__scalars">
                    {renderImportScalar('fullName', 'Name', profile.personalInfo.fullName, importedCvData.fullName, (value) => setImportedCvData((current) => current ? { ...current, fullName: value } : current))}
                    {renderImportScalar('professionalTitle', 'Professional title', profile.personalInfo.title, importedCvData.professionalTitle, (value) => setImportedCvData((current) => current ? { ...current, professionalTitle: value } : current))}
                    {renderImportScalar('bio', 'Summary', profile.personalInfo.summary, importedCvData.bio, (value) => setImportedCvData((current) => current ? { ...current, bio: value } : current), true)}
                    {renderImportScalar('linkedinUrl', 'LinkedIn URL', profile.personalInfo.linkedin, importedCvData.linkedinUrl, (value) => setImportedCvData((current) => current ? { ...current, linkedinUrl: value } : current))}
                    {renderImportScalar('website', 'Website', profile.personalInfo.website, importedCvData.website, (value) => setImportedCvData((current) => current ? { ...current, website: value } : current))}
                    {renderImportScalar('country', 'Country', onboardingLocation.country, importedCvData.country, (value) => setImportedCvData((current) => current ? { ...current, country: value } : current))}
                    {renderImportScalar('state', 'State or region', onboardingLocation.state, importedCvData.state, (value) => setImportedCvData((current) => current ? { ...current, state: value } : current))}
                    {renderImportScalar('city', 'City', onboardingLocation.city, importedCvData.city, (value) => setImportedCvData((current) => current ? { ...current, city: value } : current))}
                  </div>
                  <div className="seeker-cv-import-review__sections">
                    {importReviewLists.map((group) => (
                      <fieldset className="seeker-cv-import-review__section" key={group.key}>
                        <legend>{group.title}{cvImportConfidence?.fields[group.key] !== undefined ? ` · ${Math.round(cvImportConfidence.fields[group.key] * 100)}% confidence` : ''}</legend>
                        {group.incoming.length === 0
                          ? <p>No imported {group.title.toLowerCase()} were identified. Existing entries will be preserved.</p>
                          : group.incoming.map((entry) => (
                            <div className="seeker-cv-import-review__entry-row" key={entry.id}>
                              <label className="seeker-cv-import-review__entry">
                                <input
                                  type="checkbox"
                                  checked={selectedImportEntries[group.key].includes(entry.id)}
                                  onChange={(event) => setSelectedImportEntries((current) => ({
                                    ...current,
                                    [group.key]: event.target.checked
                                      ? [...current[group.key], entry.id]
                                      : current[group.key].filter((id) => id !== entry.id),
                                  }))}
                                />
                                <span>{entry.label}</span>
                              </label>
                              {group.key !== 'skills' && renderImportEntryEditor(group.key, entry.id)}
                              {group.key === 'skills' && (
                                <label className="seeker-cv-import-review__skill-edit">
                                  <span>Edit imported skill</span>
                                  <input
                                    value={entry.id}
                                    onChange={(event) => {
                                      const edited = event.target.value;
                                      setImportedCvData((current) => current ? {
                                        ...current,
                                        skills: (current.skills ?? []).map((skill) => skill === entry.id ? edited : skill),
                                      } : current);
                                      setSelectedImportEntries((current) => ({
                                        ...current,
                                        skills: current.skills.map((skill) => skill === entry.id ? edited : skill),
                                      }));
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          ))}
                        <label className="seeker-profile-check">
                          <input
                            type="checkbox"
                            checked={replaceImportSections[group.key]}
                            disabled={group.incoming.length === 0}
                            onChange={(event) => setReplaceImportSections((current) => ({ ...current, [group.key]: event.target.checked }))}
                          />
                          <span>Replace all {group.title.toLowerCase()} in the draft</span>
                        </label>
                        {replaceImportSections[group.key] && (
                          <div className="seeker-cv-import-review__removals" role="status">
                            <strong>Confirming this will remove {group.existing.length} existing {group.title.toLowerCase()} entry/entries:</strong>
                            {group.existing.length
                              ? <ul>{group.existing.map((entry, index) => <li key={`${group.key}-existing-${index}`}>{entry}</li>)}</ul>
                              : <p>There are no existing entries in this section.</p>}
                            <span>{selectedImportEntries[group.key].length} selected imported entry/entries will remain.</span>
                          </div>
                        )}
                      </fieldset>
                    ))}
                  </div>
                  <div className="seeker-cv-import-review__actions">
                    <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={cancelCvImportReview}>Cancel import</button>
                    <button type="button" className="seeker-step-button seeker-step-button--primary" onClick={applyReviewedCvImport}>Apply reviewed changes to draft</button>
                  </div>
                  <p className="seeker-cv-import-review__save-note">This only updates the in-page draft. You can edit the applied entries in the builder; use Save to persist them.</p>
                </section>
              )}

              {(cvWorkflowMode === 'template' || cvWorkflowMode === 'imported') && (
                <>
                  <div className="seeker-cv-template-choices" aria-label="CV templates">
                    {TEMPLATES.filter((template) => !template.advanced).map((template) => (
                      <button type="button" key={template.id} className={selectedTemplate === template.style ? 'seeker-cv-template-choice seeker-cv-template-choice--active' : 'seeker-cv-template-choice'} onClick={() => handleTemplateSelection(template.style)}>
                        <span>{template.name}</span>
                        <small>{template.description}</small>
                      </button>
                    ))}
                  </div>
                  <div className="seeker-cv-advanced-templates" aria-labelledby="advanced-cv-designs-title">
                    <div className="seeker-cv-advanced-templates__heading">
                      <div>
                        <span className="seeker-cv-summary__eyebrow">Advanced CV</span>
                        <h3 id="advanced-cv-designs-title">Advanced CV designs</h3>
                        <p>Premium presentation options for a more tailored CV.</p>
                      </div>
                      {!canUseAdvancedCv ? <div className="seeker-cv-advanced-templates__actions"><span className="seeker-cv-advanced-templates__locked">Professional plan feature</span><button type="button" onClick={() => openUpgradePrompt('AI_CV_IMPROVEMENT', 'Advanced CV templates')}>Unlock with Professional</button></div> : null}
                    </div>
                    <div className="seeker-cv-template-choices seeker-cv-template-choices--advanced">
                      {TEMPLATES.filter((template) => template.advanced).map((template) => (
                        <button
                          type="button"
                          key={template.id}
                          disabled={!canUseAdvancedCv}
                          aria-label={canUseAdvancedCv ? `Use ${template.name} CV design` : `${template.name} requires Advanced CV`}
                          className={`${selectedTemplate === template.style && canUseAdvancedCv ? 'seeker-cv-template-choice seeker-cv-template-choice--active' : 'seeker-cv-template-choice'}${!canUseAdvancedCv ? ' seeker-cv-template-choice--locked' : ''}`}
                          onClick={() => handleTemplateSelection(template.style)}
                        >
                          <span className="seeker-cv-template-thumb" aria-hidden="true"><CVTemplateRenderer data={sampleCVData} template={template.style} /></span>
                          <span>{template.name}</span>
                          <small>{canUseAdvancedCv ? template.description : 'Available with an eligible subscription'}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                  {cvWorkflowMode === 'imported' && (
                    <div className="seeker-cv-import-status" role="status">
                      <strong>Your CV information has been imported</strong>
                      <span>Review the guided sections below before updating your LeamJobs CV.</span>
                    </div>
                  )}
                  <div id="cv-preview-container" className="seeker-cv-rendered-preview">
                    <CVTemplateRenderer data={cvExportData} template={renderedTemplate} />
                  </div>
                  <div className="seeker-cv-workspace__actions">
                    <button type="button" onClick={handleEditCvContent}><FaEdit /> Edit CV content</button>
                    <button type="button" onClick={openCvDownloadModal} disabled={isDownloadingCv} aria-busy={isDownloadingCv}><FaDownload /> Download CV</button>
                  </div>
                </>
              )}

              {cvImportStatus === 'review' && importedCvData && (
                <div className="seeker-cv-import-review">
                  <strong>Information imported from {cvImportSourceFormat?.toUpperCase() || 'your CV'}</strong>
                  <span>Review the information below in the guided editor before updating your LeamJobs profile.</span>
                  {cvImportWarnings.length > 0 && (
                    <ul className="seeker-cv-import-warnings">
                      {cvImportWarnings.map((warning) => <li key={warning}>{warning}</li>)}
                    </ul>
                  )}
                  <button type="button" className="seeker-cv-import-review__action" onClick={handleEditCvContent}>Review imported information</button>
                </div>
              )}
            </section>

            {canUseProfileStrength ? <section className="seeker-card seeker-profile-strength" aria-labelledby="profile-strength-title">
              <div className="seeker-ai-panel__heading"><div><span className="seeker-cv-summary__eyebrow">Advanced profile</span><h2 id="profile-strength-title">Profile strength</h2><p>Measured from the information currently in your profile.</p></div>{profileStrength ? <strong className="seeker-profile-strength__score">{profileStrength.score}%</strong> : null}</div>
              {profileStrengthError ? <p role="alert" className="seeker-ai-panel__error">{profileStrengthError}</p> : null}
              {profileStrength ? <><div className="seeker-profile-strength__grid">{profileStrength.dimensions.map((dimension) => <div key={dimension.label}><span>{dimension.label}</span><strong>{dimension.complete ? 'Complete' : 'Needs attention'}</strong></div>)}</div>{profileStrength.recommendations.length ? <ul className="seeker-profile-strength__recommendations">{profileStrength.recommendations.slice(0, 4).map((recommendation) => <li key={recommendation}>{recommendation}</li>)}</ul> : <p className="seeker-profile-strength__complete">Your profile covers all measured dimensions.</p>}</> : <p role="status">Calculating your profile strength...</p>}
            </section> : subscriptionStateResolved ? (
              <section className="seeker-card seeker-profile-strength seeker-profile-strength--locked" aria-labelledby="profile-strength-title">
                <div className="seeker-ai-panel__heading"><div><span className="seeker-cv-summary__eyebrow">Premium feature</span><h2 id="profile-strength-title">Advanced profile strength</h2><p>Get a detailed breakdown of your profile completeness and actionable improvements.</p></div></div>
                <button type="button" onClick={() => openUpgradePrompt('PROFILE_STRENGTH', 'Advanced profile strength')}>Unlock with Premium</button>
              </section>
            ) : null}

            <section className="seeker-card seeker-ai-panel" aria-labelledby="ai-profile-tools-title">
              <div className="seeker-ai-panel__heading">
                <div><span className="seeker-cv-summary__eyebrow">Professional AI</span><h2 id="ai-profile-tools-title">Profile and CV guidance</h2><p>Review suggestions before changing your profile or CV.</p></div>
                {(!canUseProfileAssistant && !canUseCvOptimizer) ? <span className="seeker-cv-advanced-templates__locked">Professional plan feature</span> : null}
              </div>
              <label className="seeker-ai-panel__request"><span>What would you like help with?</span><textarea value={aiRequest} onChange={(event) => setAiRequest(event.target.value)} maxLength={500} rows={2} disabled={!canUseProfileAssistant && !canUseCvOptimizer} /></label>
              <div className="seeker-ai-panel__actions">
                <button type="button" onClick={startOptimizeProfileFlow} disabled={isAiLoading}>Optimize Profile</button>
                <button type="button" onClick={() => canUseProfileAssistant ? void runProfileAssistant() : openUpgradePrompt('AI_CV_REVIEW', 'AI-powered profile review')} disabled={isAiLoading}>{isAiLoading ? 'Thinking...' : canUseProfileAssistant ? 'Improve profile' : 'Unlock profile review'}</button>
                <button type="button" onClick={() => canUseCvOptimizer ? void runCvOptimizer() : openUpgradePrompt('AI_CV_IMPROVEMENT', 'AI CV improvement')} disabled={isAiLoading}>{canUseCvOptimizer ? 'Optimize CV' : 'Unlock CV improvement'}</button>
              </div>
              {aiError ? <p role="alert" className="seeker-ai-panel__error">{aiError}</p> : null}
              {aiSuggestions.length > 0 ? <div className="seeker-ai-panel__results"><h3>Profile suggestions</h3>{aiSuggestions.map((item, index) => <article key={`${item.section}-${index}`}><strong>{item.section}</strong><p>{item.suggestion}</p><small>{item.reason}</small><button type="button" onClick={() => handleSuggestionUse(item.section, item.suggestion)}>Use in editor</button></article>)}</div> : null}
              {aiCvSuggestions.length > 0 ? <div className="seeker-ai-panel__results"><h3>CV suggestions</h3>{aiCvSuggestions.map((item, index) => <article key={`${item.section}-${index}`}><strong>{item.section}</strong><p>{item.suggested}</p><small>{item.reason}</small><button type="button" onClick={() => handleSuggestionUse(item.section, item.suggested)}>Use in editor</button></article>)}</div> : null}
            </section>

            <nav id="seeker-profile-editor" className="seeker-cv-steps" aria-label="CV sections">
              {steps.map((step) => (
                <button
                  className={activeStep === step.key ? 'seeker-cv-step--active' : step.key === 'personal' && profile.personalInfo.fullName ? 'seeker-cv-step--done' : ''}
                  type="button"
                  key={step.key}
                  onClick={() => setActiveStep(step.key)}
                >
                  <span>{step.key === 'personal' ? <FaCheck /> : steps.findIndex((item) => item.key === step.key) + 1}</span>
                  {step.label}
                </button>
              ))}
            </nav>

            {validationIssues.length > 0 && (
              <section className="seeker-profile-validation-summary" role="alert" aria-labelledby="profile-validation-title">
                <strong id="profile-validation-title">Please fix the following before saving:</strong>
                <ul>
                  {validationIssues.map((issue, index) => <li key={`${issue.path}-${index}`}>{issue.displayMessage}{issue.guidance && <small>{issue.guidance}</small>}</li>)}
                </ul>
              </section>
            )}

            <section className="seeker-profile-grid">
              <div className="seeker-profile-main">
                {activeStep === 'personal' && (
                  <section className="seeker-card seeker-editor-card seeker-cv-personal-summary">
                    <div className="seeker-editor-card__heading">
                      <div>
                        <h2>Personal details used in your CV</h2>
                        <p>These details come from your profile settings and are included in your CV preview.</p>
                      </div>
                      <Link className="seeker-profile-account-card__action" to="/seeker/profile">Edit profile settings</Link>
                    </div>
                    <dl className="seeker-settings-account-fields">
                      <div><dt>Name</dt><dd>{profile.personalInfo.fullName || 'Add your name in Profile Settings'}</dd></div>
                      <div><dt>Professional title</dt><dd id="profile-title-field">{profile.personalInfo.title || 'Add a professional title in Profile Settings'}</dd></div>
                      <div><dt>Email</dt><dd>{profile.personalInfo.email || 'Not available'}</dd></div>
                      <div><dt>Phone</dt><dd>{profile.personalInfo.phone || 'Not available'}</dd></div>
                      <div><dt>Location</dt><dd>{profile.personalInfo.location || 'Add a location in Profile Settings'}</dd></div>
                      <div><dt>Website</dt><dd>{profile.personalInfo.website || 'Optional — add a website in the links section'}</dd></div>
                    </dl>
                    <div className="seeker-cv-personal-summary__ai">
                      {renderInlineAiButton('title', 'Suggest a professional title')}
                      {renderAiPreview('profile-title-field', 'personal')}
                    </div>
                  </section>
                )}

                {activeStep === 'summary' && (
                  <section className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading">
                      <div>
                        <h2>Profile Summary</h2>
                        <p>Tell employers a little about yourself, your experience, and the kind of work you do.</p>
                      </div>
                    </div>

                    <form className="seeker-profile-form">
                      <label htmlFor="profile-summary-field">
                        <span className="seeker-field-header">
                          <span>Profile Summary</span>
                          {renderInlineAiButton('summary', 'Improve with AI')}
                        </span>
                        <textarea
                          id="profile-summary-field"
                          className="seeker-profile-summary"
                          value={profile.personalInfo.summary}
                          rows={6}
                          placeholder="Write a short summary about your work, strengths, and what you are looking for."
                          onChange={(event) => updatePersonalInfo('summary', event.target.value)}
                        />
                      </label>
                      {renderAiPreview('profile-summary-field', 'summary')}
                    </form>
                  </section>
                )}

                {activeStep === 'experience' && (
                  <section id="experience-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading">
                      <div>
                        <h2>Experience</h2>
                        <p>Add your work experience in reverse chronological order.</p>
                      </div>
                      {renderInlineAiButton('experience', 'Improve with AI')}
                      <div className="seeker-editor-card__tools">
                        <button type="button" aria-label="Reorder section"><FaGripVertical /></button>
                        <button type="button" aria-label="Edit section"><FaEdit /></button>
                        <button type="button" aria-label="Add experience" onClick={addExperience}><FaPlus /></button>
                      </div>
                    </div>

                    {profile.experience.length === 0 ? (
                      <div className="seeker-step-empty-state">
                        <p>No experience yet? You can skip this step and come back later.</p>
                      </div>
                    ) : (
                      <div className="seeker-form-list">
                        {profile.experience.map((item) => (
                          <div className="seeker-form-item" key={item.id}>
                            <div className="seeker-form-item__header">
                              <strong>Role #{profile.experience.indexOf(item) + 1}</strong>
                              <button type="button" className="seeker-delete-button" onClick={() => removeExperience(item.id)}>
                                <FaTrash />
                              </button>
                            </div>

                            <form className="seeker-profile-form">
                              <label className={getValidationIssue(`experience.${profile.experience.indexOf(item)}.jobTitle`) ? 'seeker-field--invalid' : ''}>
                                <span>Job Title</span>
                                <input type="text" value={item.jobTitle} aria-invalid={Boolean(getValidationIssue(`experience.${profile.experience.indexOf(item)}.jobTitle`))} aria-describedby={getValidationIssue(`experience.${profile.experience.indexOf(item)}.jobTitle`) ? `experience-${profile.experience.indexOf(item)}-jobTitle-error` : undefined} onChange={(event) => updateExperience(item.id, 'jobTitle', event.target.value)} />
                                {renderValidationMessage(`experience.${profile.experience.indexOf(item)}.jobTitle`)}
                              </label>
                              <label className={getValidationIssue(`experience.${profile.experience.indexOf(item)}.company`) ? 'seeker-field--invalid' : ''}>
                                <span>Company</span>
                                <input type="text" value={item.company} aria-invalid={Boolean(getValidationIssue(`experience.${profile.experience.indexOf(item)}.company`))} aria-describedby={getValidationIssue(`experience.${profile.experience.indexOf(item)}.company`) ? `experience-${profile.experience.indexOf(item)}-company-error` : undefined} onChange={(event) => updateExperience(item.id, 'company', event.target.value)} />
                                {renderValidationMessage(`experience.${profile.experience.indexOf(item)}.company`)}
                              </label>
                              <div className="seeker-profile-form__split">
                                <label className={getValidationIssue(`experience.${profile.experience.indexOf(item)}.startDate`) ? 'seeker-field--invalid' : ''}>
                                  <span>Start Date</span>
                                  <div className="seeker-date-input">
                                    <input type="text" value={item.startDate} aria-invalid={Boolean(getValidationIssue(`experience.${profile.experience.indexOf(item)}.startDate`))} aria-describedby={getValidationIssue(`experience.${profile.experience.indexOf(item)}.startDate`) ? `experience-${profile.experience.indexOf(item)}-startDate-error` : undefined} onChange={(event) => updateExperience(item.id, 'startDate', event.target.value)} />
                                    <FaCalendarAlt />
                                  </div>
                                  {renderValidationMessage(`experience.${profile.experience.indexOf(item)}.startDate`)}
                                </label>
                                <label className={getValidationIssue(`experience.${profile.experience.indexOf(item)}.endDate`) ? 'seeker-field--invalid' : ''}>
                                  <span>End Date</span>
                                  <div className="seeker-date-input">
                                    <input type="text" value={item.endDate} aria-invalid={Boolean(getValidationIssue(`experience.${profile.experience.indexOf(item)}.endDate`))} aria-describedby={getValidationIssue(`experience.${profile.experience.indexOf(item)}.endDate`) ? `experience-${profile.experience.indexOf(item)}-endDate-error` : undefined} onChange={(event) => updateExperience(item.id, 'endDate', event.target.value)} disabled={item.currentlyWorking === true} />
                                    <FaCalendarAlt />
                                  </div>
                                  {renderValidationMessage(`experience.${profile.experience.indexOf(item)}.endDate`)}
                                </label>
                              </div>
                              <label className="seeker-profile-check">
                                <input type="checkbox" checked={item.currentlyWorking === true} onChange={(event) => updateExperience(item.id, 'currentlyWorking', event.target.checked)} />
                                <span>I currently work here</span>
                              </label>
                              <label>
                                <span className="seeker-field-header">
                                  <span>Job Description</span>
                                  {renderInlineAiButton('experience', 'Improve with AI')}
                                </span>
                                <div className="seeker-rich-editor">
                                  <div className="seeker-rich-editor__toolbar" aria-label="Formatting toolbar">
                                    <strong>B</strong>
                                    <em>I</em>
                                    <u>U</u>
                                    <span>•</span>
                                    <span>1.</span>
                                    <FaEdit />
                                  </div>
                                  <textarea id={`experience-description-${item.id}`} value={item.description} onChange={(event) => updateExperience(item.id, 'description', event.target.value)} />
                                </div>
                              </label>
                              {renderAiPreview(profile.experience[0]?.id ? `experience-description-${profile.experience[0].id}` : 'experience-root', 'experience')}
                            </form>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {activeStep === 'education' && (
                  <section id="education-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading">
                      <div><h2>Education</h2><p>Add your education and training.</p></div>
                      <div className="seeker-editor-card__tools">
                        {renderInlineAiButton('education', 'Improve with AI')}
                        <button type="button" aria-label="Add education" onClick={addEducation}><FaPlus /></button>
                      </div>
                    </div>
                    {profile.education.length === 0 ? <div className="seeker-step-empty-state"><p>No education added yet? You can skip this step and return later.</p></div> : (
                      <div className="seeker-form-list">{profile.education.map((item) => (
                        <div className="seeker-form-item" key={item.id}>
                          <div className="seeker-form-item__header"><strong>Education #{profile.education.indexOf(item) + 1}</strong><button type="button" className="seeker-delete-button" onClick={() => removeEducation(item.id)}><FaTrash /></button></div>
                          <form className="seeker-profile-form">
                            <label className={getValidationIssue(`education.${profile.education.indexOf(item)}.degree`) ? 'seeker-field--invalid' : ''}><span>Degree</span><input id={`education-degree-${item.id}`} type="text" value={item.degree} aria-invalid={Boolean(getValidationIssue(`education.${profile.education.indexOf(item)}.degree`))} onChange={(event) => updateEducation(item.id, 'degree', event.target.value)} />{renderValidationMessage(`education.${profile.education.indexOf(item)}.degree`)}</label>
                            <label className={getValidationIssue(`education.${profile.education.indexOf(item)}.school`) ? 'seeker-field--invalid' : ''}><span>School</span><input type="text" value={item.school} aria-invalid={Boolean(getValidationIssue(`education.${profile.education.indexOf(item)}.school`))} onChange={(event) => updateEducation(item.id, 'school', event.target.value)} />{renderValidationMessage(`education.${profile.education.indexOf(item)}.school`)}</label>
                            <label className={getValidationIssue(`education.${profile.education.indexOf(item)}.year`) ? 'seeker-field--invalid' : ''}><span>Year</span><input type="text" value={item.year} aria-invalid={Boolean(getValidationIssue(`education.${profile.education.indexOf(item)}.year`))} onChange={(event) => updateEducation(item.id, 'year', event.target.value)} />{renderValidationMessage(`education.${profile.education.indexOf(item)}.year`)}</label>
                            <label><span>Education details (optional)</span><textarea value={item.details ?? ''} maxLength={2000} onChange={(event) => updateEducation(item.id, 'details', event.target.value)} /></label>
                          </form>
                          {renderAiPreview(profile.education[0]?.id ? `education-degree-${profile.education[0].id}` : 'education-root', 'education')}
                        </div>
                      ))}</div>
                    )}
                  </section>
                )}

                {activeStep === 'skills' && (
                  <section id="skills-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading"><div><h2>Skills</h2><p>Highlight the strengths and abilities that matter most to employers.</p></div><div className="seeker-editor-card__tools">{renderInlineAiButton('skills', 'Suggest Skills')}<button type="button" aria-label="Add skill" onClick={() => openAddPanel('skill')}><FaPlus /></button></div></div>
                    {addPanel === 'skill' && renderAddPanel('skill')}
                    {profile.skills.length === 0 ? <div className="seeker-step-empty-state"><p>No skills added yet. You can skip this step and return later.</p></div> : <div className="seeker-form-list">{profile.skills.map((skill, index) => <div className="seeker-form-item seeker-form-item--inline" key={`${skill}-${index}`}><input id={index === 0 ? 'skill-input-0' : undefined} type="text" list="skill-suggestions" value={skill} placeholder="Type a skill or choose a suggestion" onChange={(event) => updateSkill(index, event.target.value)} /><button type="button" className="seeker-delete-button" onClick={() => removeSkill(index)}><FaTrash /></button></div>)}</div>}
                    {renderAiPreview(profile.skills.length > 0 ? 'skill-input-0' : 'skills-root', 'skills')}
                    <datalist id="skill-suggestions">{skillSuggestions.map((skill) => <option value={skill} key={skill} />)}</datalist>
                  </section>
                )}

                {activeStep === 'certifications' && (
                  <section id="certifications-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading"><div><h2>Qualifications</h2><p>Show qualifications, awards, and credentials that strengthen your profile.</p></div><div className="seeker-editor-card__tools">{renderInlineAiButton('certifications', 'Improve with AI')}<button type="button" aria-label="Add qualification" onClick={() => openAddPanel('qualification')}><FaPlus /></button></div></div>
                    {addPanel === 'qualification' && renderAddPanel('qualification')}
                    {profile.certifications.length === 0 ? <div className="seeker-step-empty-state"><p>No qualifications added yet. You can skip this step for now.</p></div> : <div className="seeker-form-list">{profile.certifications.map((item) => <div className="seeker-form-item" key={item.id}><div className="seeker-form-item__header"><strong>Certification</strong><button type="button" className="seeker-delete-button" onClick={() => removeCertification(item.id)}><FaTrash /></button></div><form className="seeker-profile-form"><label className={getValidationIssue(`certifications.${profile.certifications.indexOf(item)}.name`) ? 'seeker-field--invalid' : ''}><span>Qualification or Certificate</span><input id={profile.certifications.indexOf(item) === 0 ? `certification-name-${item.id}` : undefined} type="text" list="qualification-suggestions" value={item.name} placeholder="Type a qualification or choose a suggestion" aria-invalid={Boolean(getValidationIssue(`certifications.${profile.certifications.indexOf(item)}.name`))} onChange={(event) => updateCertification(item.id, 'name', event.target.value)} />{renderValidationMessage(`certifications.${profile.certifications.indexOf(item)}.name`)}</label><label className={getValidationIssue(`certifications.${profile.certifications.indexOf(item)}.issuer`) ? 'seeker-field--invalid' : ''}><span>Issuer</span><input type="text" value={item.issuer} aria-invalid={Boolean(getValidationIssue(`certifications.${profile.certifications.indexOf(item)}.issuer`))} onChange={(event) => updateCertification(item.id, 'issuer', event.target.value)} />{renderValidationMessage(`certifications.${profile.certifications.indexOf(item)}.issuer`)}</label></form></div>)}</div>}
                    {renderAiPreview(profile.certifications[0]?.id ? `certification-name-${profile.certifications[0].id}` : 'certifications-root', 'certifications')}
                    <datalist id="qualification-suggestions">{qualificationSuggestions.map((qualification) => <option value={qualification} key={qualification} />)}</datalist>
                  </section>
                )}

                {activeStep === 'languages' && (
                  <section id="languages-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading"><div><h2>Languages</h2><p>Add languages you speak and choose your proficiency.</p></div><button type="button" aria-label="Add language" onClick={addLanguage}><FaPlus /></button></div>
                    {profile.languages.length === 0 ? <div className="seeker-step-empty-state"><p>No languages added yet. You can skip this step and return later.</p></div> : <div className="seeker-form-list">{profile.languages.map((item) => <div className="seeker-form-item" key={item.id}><div className="seeker-form-item__header"><strong>Language</strong><button type="button" className="seeker-delete-button" onClick={() => removeLanguage(item.id)}><FaTrash /></button></div><div className="seeker-profile-form__split"><div className={`seeker-combobox ${getValidationIssue(`languages.${profile.languages.indexOf(item)}.name`) ? 'seeker-field--invalid' : ''}`}><label htmlFor={`language-${item.id}`}>Language</label><input id={profile.languages.indexOf(item) === 0 ? `language-name-${item.id}` : `language-${item.id}`} value={languageQueries[item.id] ?? item.name} placeholder="Search or type a language" aria-invalid={Boolean(getValidationIssue(`languages.${profile.languages.indexOf(item)}.name`))} onFocus={() => setOpenLanguageId(item.id)} onChange={(event) => { setLanguageQueries((current) => ({ ...current, [item.id]: event.target.value })); updateLanguage(item.id, 'name', event.target.value); setOpenLanguageId(item.id); }} onKeyDown={(event) => { const options = getLanguageSuggestions(onboardingLocation.country, languageQueries[item.id] ?? item.name); if (event.key === 'Escape') setOpenLanguageId(null); if (event.key === 'Enter' && options[0]) { event.preventDefault(); selectLanguage(item.id, options[0]); } }} />{openLanguageId === item.id && getLanguageSuggestions(onboardingLocation.country, languageQueries[item.id] ?? item.name).length > 0 && <div className="seeker-combobox__options" role="listbox">{getLanguageSuggestions(onboardingLocation.country, languageQueries[item.id] ?? item.name).map((language) => <button type="button" role="option" key={language} onMouseDown={(event) => event.preventDefault()} onClick={() => selectLanguage(item.id, language)}>{language}</button>)}</div>}{renderValidationMessage(`languages.${profile.languages.indexOf(item)}.name`)}</div><label className={getValidationIssue(`languages.${profile.languages.indexOf(item)}.proficiency`) ? 'seeker-field--invalid' : ''}><span>Proficiency</span><select value={item.proficiency} aria-invalid={Boolean(getValidationIssue(`languages.${profile.languages.indexOf(item)}.proficiency`))} onChange={(event) => updateLanguage(item.id, 'proficiency', event.target.value)}>{['Basic', 'Conversational', 'Professional', 'Fluent', 'Native'].map((level) => <option key={level}>{level}</option>)}</select>{renderValidationMessage(`languages.${profile.languages.indexOf(item)}.proficiency`)}</label></div></div>)}</div>}
                    {renderAiPreview(primaryLanguageId, 'languages')}
                  </section>
                )}

                {activeStep === 'projects' && (
                  <section id="projects-root" className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading"><div><h2>Projects &amp; Work Samples</h2><p>Show client jobs, creative work, services, repairs, business work, or software projects.</p></div><button type="button" aria-label="Add project" onClick={addProject}><FaPlus /></button></div>
                    {profile.projects.length === 0 ? <div className="seeker-step-empty-state"><p>No work samples yet. You can skip this step and return later.</p></div> : <div className="seeker-form-list">{profile.projects.map((item) => <div className="seeker-form-item" key={item.id}><div className="seeker-form-item__header"><strong>Work Sample</strong><button type="button" className="seeker-delete-button" onClick={() => removeProject(item.id)}><FaTrash /></button></div><form className="seeker-profile-form"><label className={getValidationIssue(`projects.${profile.projects.indexOf(item)}.name`) ? 'seeker-field--invalid' : ''}><span>Work or project name</span><input value={item.name} placeholder="e.g. Bridal Makeup for a Wedding" aria-invalid={Boolean(getValidationIssue(`projects.${profile.projects.indexOf(item)}.name`))} onChange={(event) => updateProject(item.id, 'name', event.target.value)} />{renderValidationMessage(`projects.${profile.projects.indexOf(item)}.name`)}</label><label><span>Description</span><textarea id={profile.projects.indexOf(item) === 0 ? `project-description-${item.id}` : undefined} value={item.description} placeholder="Describe what you did and the result." onChange={(event) => updateProject(item.id, 'description', event.target.value)} /></label><label><span>Tools or technologies used (optional)</span><input value={item.technologies.join(', ')} placeholder="Optional: tools, materials, or technologies" onChange={(event) => updateProjectTechnologies(item.id, event.target.value)} /></label><div className="seeker-profile-form__split"><label><span>Work/project link (optional)</span><input type="url" value={item.projectUrl} placeholder="Website, portfolio, social media, or other link" onChange={(event) => updateProject(item.id, 'projectUrl', event.target.value)} /></label><label><span>GitHub URL (optional)</span><input type="url" value={item.githubUrl} onChange={(event) => updateProject(item.id, 'githubUrl', event.target.value)} /></label></div><div className="seeker-profile-form__split"><label><span>Start date (optional)</span><input type="month" value={item.startDate} onChange={(event) => updateProject(item.id, 'startDate', event.target.value)} /></label><label><span>End date (optional)</span><input type="month" value={item.endDate} onChange={(event) => updateProject(item.id, 'endDate', event.target.value)} /></label></div></form></div>)}</div>}
                    {renderAiPreview(primaryProjectId, 'projects')}
                  </section>
                )}

                {activeStep === 'linkedin' && (
                  <section className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading">
                      <div><h2>Professional links</h2><p>Add optional public links to include in your CV.</p></div>
                      {renderInlineAiButton('linkedin', 'Improve with AI')}
                    </div>
                    <form className="seeker-profile-form">
                      <label className={getValidationIssue('linkedinUrl') ? 'seeker-field--invalid' : ''} htmlFor="linkedin-field">
                        <span>LinkedIn profile URL</span>
                        <input id="linkedin-field" type="url" value={profile.personalInfo.linkedin} aria-invalid={Boolean(getValidationIssue('linkedinUrl'))} onChange={(event) => updatePersonalInfo('linkedin', event.target.value)} />
                        {renderValidationMessage('linkedinUrl')}
                      </label>
                      <label className={getValidationIssue('website') ? 'seeker-field--invalid' : ''} htmlFor="website-field">
                        <span>Website URL</span>
                        <input id="website-field" type="url" value={profile.personalInfo.website} aria-invalid={Boolean(getValidationIssue('website'))} onChange={(event) => updatePersonalInfo('website', event.target.value)} />
                        {renderValidationMessage('website')}
                      </label>
                      {renderAiPreview('linkedin-field', 'linkedin')}
                    </form>
                  </section>
                )}

                {activeStep === 'review' && (
                  <section className="seeker-card seeker-editor-card">
                    <div className="seeker-editor-card__heading">
                      <div>
                        <h2>Review your CV</h2>
                        <p>Check the main sections of your profile before saving.</p>
                      </div>
                    </div>
                    <div className="seeker-step-review">
                      <div className="seeker-step-review__grid">
                        <div><strong>Personal details</strong>{renderReviewStatus(Boolean(profile.personalInfo.fullName.trim()), profile.personalInfo.fullName || 'Complete')}</div>
                        <div><strong>Summary</strong>{renderReviewStatus(Boolean(profile.personalInfo.summary.trim()), 'Complete')}</div>
                        <div><strong>Experience</strong>{renderReviewStatus(profile.experience.length > 0, `${profile.experience.length} item(s)`)}</div>
                        <div><strong>Education</strong>{renderReviewStatus(profile.education.length > 0, `${profile.education.length} item(s)`)}</div>
                        <div><strong>Skills</strong>{renderReviewStatus(profile.skills.length > 0, `${profile.skills.length} skill(s)`)}</div>
                        <div><strong>Qualifications</strong>{renderReviewStatus(profile.certifications.length > 0, `${profile.certifications.length} item(s)`)}</div>
                        <div><strong>Languages</strong>{renderReviewStatus(profile.languages.length > 0, `${profile.languages.length} language(s)`)}</div>
                        <div><strong>Work samples</strong>{renderReviewStatus(profile.projects.length > 0, `${profile.projects.length} item(s)`)}</div>
                        <div><strong>LinkedIn</strong>{renderReviewStatus(Boolean(profile.personalInfo.linkedin.trim()), 'Complete')}</div>
                      </div>
                    </div>
                  </section>
                )}
          </div>

          <aside className="seeker-profile-side">
            <section className="seeker-card seeker-skill-card">
              <div className="seeker-section-heading">
                <h2>Skills</h2>
                <button type="button" onClick={() => openAddPanel('skill')}><FaPlus /> Add</button>
              </div>
              <div className="seeker-profile-tags">
                {profile.skills.map((skill, index) => (
                  <span key={`${skill}-${index}`}>{skill}</span>
                ))}
              </div>
            </section>

            <section className="seeker-card seeker-skill-card">
              <div className="seeker-section-heading">
                <h2>Qualifications</h2>
                <button type="button" onClick={() => openAddPanel('qualification')}><FaPlus /> Add</button>
              </div>
              <div className="seeker-qualification-list">
                {profile.certifications.map((item) => (
                  <p key={item.id}><FaGraduationCap /> {item.name || 'New certification'}</p>
                ))}
              </div>
            </section>
          </aside>
            </section>
            {renderStepControls(activeStep)}
          </>
        )}
      </main>

      <div className="seeker-profile-actions">
        {mode === 'cv' ? (
          <button type="button" onClick={() => void handleUpdateProfile()} disabled={isSaving || isUploadingFile} aria-busy={isSaving || isUploadingFile}>
            {isSaving || isUploadingFile ? <span className="leamjobs-spinner" aria-hidden="true" /> : <FaRegSave />} {isUploadingFile ? 'Uploading...' : isSaving ? 'Saving...' : 'Save CV'}
          </button>
        ) : (
          <button type="button" onClick={() => void handleSaveSettings()} disabled={isSettingsSaving || isSaving} aria-busy={isSettingsSaving}>
            {isSettingsSaving ? <span className="leamjobs-spinner" aria-hidden="true" /> : <FaRegSave />} {isSettingsSaving ? 'Saving settings...' : 'Save Profile Settings'}
          </button>
        )}
      </div>

      {pendingNavigation && (
        <div className="seeker-profile-confirmation-backdrop" role="presentation">
          <section className="seeker-profile-confirmation" role="dialog" aria-modal="true" aria-labelledby="unsaved-cv-title" aria-describedby="unsaved-cv-description">
            <div>
              <span className="seeker-cv-summary__eyebrow">Unsaved changes</span>
              <h2 id="unsaved-cv-title">Save your CV changes?</h2>
              <p id="unsaved-cv-description">Your CV edits, template selection, or imported information have not been saved.</p>
            </div>
            <div className="seeker-profile-confirmation__actions">
              <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={() => setPendingNavigation(null)}>Stay</button>
              <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={handleLeaveWithoutSaving}>Discard changes</button>
              <button type="button" className="seeker-step-button seeker-step-button--primary" onClick={() => void handleSaveBeforeLeaving()} disabled={isSaving || isUploadingFile}>
                {isSaving ? 'Saving...' : 'Save and continue'}
              </button>
            </div>
          </section>
        </div>
      )}

      {notification && (
        <div
          className={`seeker-profile-toast seeker-profile-toast--${notification.tone}`}
          role="status"
          aria-live="polite"
        >
          <span className="seeker-profile-toast__icon">
            {notification.tone === 'error' ? <FaTimes /> : notification.tone === 'info' ? <FaMagic /> : <FaCheck />}
          </span>
          <div>
            <strong>{notification.title}</strong>
            <p>{notification.message}</p>
          </div>
          <button type="button" onClick={() => setNotification(null)} aria-label="Dismiss notification">
            <FaTimes />
          </button>
        </div>
      )}

      {isImportConfirmationOpen && (
        <div
          className="seeker-profile-confirmation-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setIsImportConfirmationOpen(false);
          }}
        >
          <section className="seeker-profile-confirmation" role="dialog" aria-modal="true" aria-labelledby="import-confirmation-title" aria-describedby="import-confirmation-message">
            <div>
              <span className="seeker-cv-summary__eyebrow">CV import</span>
              <h2 id="import-confirmation-title">Continue to CV import review?</h2>
              <p id="import-confirmation-message">Your existing editor draft and saved profile will remain unchanged while the CV is extracted. You can cancel the review or explicitly apply the changes afterward.</p>
            </div>
            <div className="seeker-profile-confirmation__actions">
              <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={() => setIsImportConfirmationOpen(false)}>Cancel</button>
              <button type="button" className="seeker-step-button seeker-step-button--primary" onClick={() => void startCvImport()} disabled={cvImportStatus === 'processing'}>Continue to review</button>
            </div>
          </section>
        </div>
      )}

      {isCvDownloadModalOpen && (
        <div className="seeker-cv-export-holder" aria-hidden="true">
          <div id="cv-download-export-container" className="seeker-cv-rendered-preview">
            <CVTemplateRenderer
              data={cvExportContent === 'selected' ? selectedCvExportData : fullCvExportData}
              template={renderedTemplate}
            />
          </div>
        </div>
      )}
      {isCvDownloadModalOpen && (
        <div
          className="seeker-cv-download-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeCvDownloadModal();
          }}
        >
          <section
            className="seeker-cv-download-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="seeker-cv-download-title"
            aria-describedby="seeker-cv-download-description"
            ref={cvDownloadModalRef}
          >
            <header className="seeker-cv-download-modal__header">
              <div>
                <span className="seeker-cv-summary__eyebrow">Your LeamJobs CV</span>
                <h2 id="seeker-cv-download-title">Download CV</h2>
              </div>
              <button type="button" className="seeker-cv-download-modal__close" onClick={closeCvDownloadModal} disabled={isDownloadingCv} aria-label="Close download options">
                <FaTimes aria-hidden="true" />
              </button>
            </header>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void handleDownloadCv();
              }}
            >
              <p id="seeker-cv-download-description" className="seeker-cv-download-modal__intro">
                Choose a file format and the content to include. Your current editor data and selected template will be used.
                Personal and contact details are included whenever available.
              </p>
              <fieldset className="seeker-cv-download-modal__choices">
                <legend>File format</legend>
                <label className={cvExportFormat === 'pdf' ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'}>
                  <input
                    ref={cvDownloadSubmitRef}
                    type="radio"
                    name="cv-export-format"
                    value="pdf"
                    checked={cvExportFormat === 'pdf'}
                    onChange={() => setCvExportFormat('pdf')}
                    disabled={isDownloadingCv}
                  />
                  <span><strong>PDF</strong><small>Template-faithful A4 pages for sharing or printing.</small></span>
                </label>
                <label className={cvExportFormat === 'docx' ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'}>
                  <input
                    type="radio"
                    name="cv-export-format"
                    value="docx"
                    checked={cvExportFormat === 'docx'}
                    onChange={() => setCvExportFormat('docx')}
                    disabled={isDownloadingCv}
                  />
                  <span><strong>Word document</strong><small>Editable .docx with template-inspired headings, colors, and section order.</small></span>
                </label>
                <label className={cvExportFormat === 'txt' ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'}>
                  <input
                    type="radio"
                    name="cv-export-format"
                    value="txt"
                    checked={cvExportFormat === 'txt'}
                    onChange={() => setCvExportFormat('txt')}
                    disabled={isDownloadingCv}
                  />
                  <span><strong>Plain text</strong><small>Lightweight .txt with all populated sections and details.</small></span>
                </label>
              </fieldset>
              <fieldset className="seeker-cv-download-modal__choices">
                <legend>Content</legend>
                <label className={cvExportContent === 'selected' ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'}>
                  <input
                    type="radio"
                    name="cv-export-content"
                    value="selected"
                    checked={cvExportContent === 'selected'}
                    onChange={() => setCvExportContent('selected')}
                    disabled={isDownloadingCv}
                  />
                  <span><strong>Selected content</strong><small>Choose which populated sections from your current CV to include. Name and contact details are included whenever available.</small></span>
                </label>
                <label className={cvExportContent === 'full' ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'}>
                  <input
                    type="radio"
                    name="cv-export-content"
                    value="full"
                    checked={cvExportContent === 'full'}
                    onChange={() => setCvExportContent('full')}
                    disabled={isDownloadingCv}
                  />
                  <span><strong>Full CV</strong><small>Include every populated supported field and entry, regardless of the section choices below.</small></span>
                </label>
              </fieldset>
              {cvExportContent === 'selected' && (
                <fieldset className="seeker-cv-download-modal__choices">
                  <legend>Included sections</legend>
                  {availableCvExportSections.length > 0 ? availableCvExportSections.map((section) => (
                    <label className={cvExportSections.includes(section) ? 'seeker-cv-download-choice seeker-cv-download-choice--active' : 'seeker-cv-download-choice'} key={section}>
                      <input
                        type="checkbox"
                        name="cv-export-section"
                        value={section}
                        checked={cvExportSections.includes(section)}
                        onChange={(event) => setCvExportSections((current) => (
                          event.target.checked
                            ? [...current, section]
                            : current.filter((selectedSection) => selectedSection !== section)
                        ))}
                        disabled={isDownloadingCv}
                      />
                      <span><strong>{cvExportSectionLabels[section]}</strong></span>
                    </label>
                  )) : <p className="seeker-cv-download-modal__intro">There are no populated optional sections to select.</p>}
                </fieldset>
              )}
              <p className="seeker-cv-download-modal__filename">
                File name <strong>{createCvFileName(profile.personalInfo.fullName || 'profile', cvExportFormat)}</strong>
              </p>
              {cvExportError && <p className="seeker-cv-download-modal__error" role="alert">{cvExportError}</p>}
              {isDownloadingCv && <p className="seeker-cv-download-modal__progress" role="status">Preparing your {cvExportFormat.toUpperCase()} file. Keep this window open…</p>}
              <footer className="seeker-cv-download-modal__actions">
                <button type="button" className="seeker-cv-download-modal__cancel" onClick={closeCvDownloadModal} disabled={isDownloadingCv}>Cancel</button>
                <button type="submit" className="seeker-cv-download-modal__submit" disabled={isDownloadingCv}>
                  {isDownloadingCv ? 'Preparing…' : 'Download'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}

      {aiApprovalModal && (
        <div
          className="seeker-ai-success-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAiApprovalModal(null);
          }}
        >
          <section className="seeker-ai-success-modal" role="dialog" aria-modal="true" aria-labelledby="profile-ai-success-title">
            <div className="seeker-ai-success-modal__icon" aria-hidden="true">✓</div>
            <div className="seeker-ai-success-modal__content">
              <span className="seeker-cv-summary__eyebrow">Profile updated</span>
              <h2 id="profile-ai-success-title">{aiApprovalModal.nextSection === 'review' ? 'Your profile is ready for review' : 'Profile updated'}</h2>
              <p>
                {aiApprovalModal.nextSection === 'review'
                  ? 'Your key profile sections are complete enough for review.'
                  : `${aiApprovalModal.completedLabel} has been updated with your approved AI content.`}
              </p>
              {aiApprovalModal.nextSection !== 'review' ? (
                <div className="seeker-ai-success-modal__next">
                  <span>Next recommended</span>
                  <strong>{aiApprovalModal.nextLabel}</strong>
                </div>
              ) : (
                <div className="seeker-ai-success-modal__next">
                  <span>Review</span>
                  <strong>Review Profile</strong>
                </div>
              )}
            </div>
            <div className="seeker-ai-success-modal__actions">
              <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={() => setAiApprovalModal(null)}>
                {aiApprovalModal.nextSection === 'review' ? 'Continue Editing' : 'Skip'}
              </button>
              <button type="button" className="seeker-step-button seeker-step-button--primary" onClick={handleAiApprovalNext}>
                {aiApprovalModal.nextSection === 'review' ? 'Review Profile' : 'Next →'}
              </button>
            </div>
          </section>
        </div>
      )}

      {aiRateLimitModal && (() => {
        const rateLimitCopy = getAiRateLimitCopy(aiRateLimitModal.retryAfterSeconds);
        return (
          <div
            className="seeker-ai-rate-limit-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setAiRateLimitModal(null);
            }}
          >
            <section className="seeker-ai-rate-limit-modal" role="dialog" aria-modal="true" aria-labelledby="ai-rate-limit-title">
              <div className="seeker-ai-rate-limit-modal__icon" aria-hidden="true">⏱</div>
              <div className="seeker-ai-rate-limit-modal__content">
                <span className="seeker-cv-summary__eyebrow">AI cooldown</span>
                <h2 id="ai-rate-limit-title">{rateLimitCopy.title}</h2>
                <p>{rateLimitCopy.description}</p>
                <p className="seeker-ai-rate-limit-modal__detail">{rateLimitCopy.detail}</p>
              </div>
              <div className="seeker-ai-rate-limit-modal__actions">
                <button type="button" ref={aiRateLimitCloseRef} className="seeker-step-button seeker-step-button--primary" onClick={() => setAiRateLimitModal(null)}>Got it</button>
              </div>
            </section>
          </div>
        );
      })()}

      {aiManualOnlyModal && (
        <div
          className="seeker-ai-manual-only-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAiManualOnlyModal(null);
          }}
        >
          <section className="seeker-ai-manual-only-modal" role="dialog" aria-modal="true" aria-labelledby="ai-manual-only-title">
            <div className="seeker-ai-manual-only-modal__icon" aria-hidden="true">⚠</div>
            <div className="seeker-ai-manual-only-modal__content">
              <span className="seeker-cv-summary__eyebrow">Manual field</span>
              <h2 id="ai-manual-only-title">This field is best kept manual</h2>
              <p>{aiManualOnlyModal.fieldLabel} is factual profile information, so AI should not rewrite it for you. Update it yourself to keep the details accurate.</p>
            </div>
            <div className="seeker-ai-manual-only-modal__actions">
              <button type="button" className="seeker-step-button seeker-step-button--secondary" onClick={() => setAiManualOnlyModal(null)}>Close</button>
              <button
                type="button"
                ref={aiManualOnlyCloseRef}
                className="seeker-step-button seeker-step-button--primary"
                onClick={() => {
                  setAiManualOnlyModal(null);
                  focusTargetField(aiManualOnlyModal.targetId);
                }}
              >
                Edit Manually
              </button>
            </div>
          </section>
        </div>
      )}

      {upgradeFeature && upgradeRequiredPlan ? (
        <SubscriptionUpgradeDialog
          featureName={upgradeFeature.featureName}
          requiredPlan={upgradeRequiredPlan}
          onClose={() => setUpgradeFeature(null)}
        />
      ) : null}

      <CVTemplateSelector
        isOpen={isTemplateModalOpen}
        selectedTemplate={selectedTemplate}
        onSelectTemplate={(template) => handleTemplateSelection(template as CVTemplateId)}
        onClose={() => setIsTemplateModalOpen(false)}
      />
    </div>
  );
}

export default ProfilePage;
