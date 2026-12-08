import React from 'react';
const LabPoliciesPage = React.lazy(() => import('./pages/LabPolicies'));
const SetupReadiness = React.lazy(() => import('./pages/SetupReadiness'));
const SetupWizard = React.lazy(() => import('./pages/SetupWizard'));
const SetupPractice = React.lazy(() => import('./pages/SetupPractice'));
import { Routes, Route, Navigate, useLocation, Link } from 'react-router-dom';
import {
    LayoutDashboard,
    TestTube2,
    FileSpreadsheet,
    FileText,
    Settings,
    User,
    Package,
    Monitor,
    Activity,
    Beaker,
    ClipboardList,
    ShieldAlert,
    Menu,
    X,
    Table,
    UserPlus,
    PanelLeftClose,
    PanelLeftOpen,
    Info,
    Loader2
} from 'lucide-react';

// Core immediate pages
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Samples from './pages/Samples';
import SampleDetail from './pages/SampleDetail';
import { buildNavItems, isNavItemActive } from './navigationConfig';
import { useLabMode } from './context/LabModeContext';

// Lazy-loaded secondary pages
const Projects = React.lazy(() => import('./pages/Projects'));
const ProjectWorkspace = React.lazy(() => import('./pages/ProjectWorkspace'));
const Inventory = React.lazy(() => import('./pages/Inventory'));
const Equipment = React.lazy(() => import('./pages/Equipment'));
const Reception = React.lazy(() => import('./pages/Reception'));
const FieldCheck = React.lazy(() => import('./pages/FieldCheck'));
const SpectralLibrary = React.lazy(() => import('./pages/SpectralLibrary'));
const ResultReports = React.lazy(() => import('./pages/ResultReports'));
const PublicReport = React.lazy(() => import('./pages/PublicReport'));
const AdminPanel = React.lazy(() => import('./pages/AdminPanel'));
const LabManagement = React.lazy(() => import('./pages/admin/LabManagement'));
const AuditLogs = React.lazy(() => import('./pages/AuditLogs'));
const Profile = React.lazy(() => import('./pages/Profile'));
const Users = React.lazy(() => import('./pages/Users'));
const DataSheet = React.lazy(() => import('./pages/DataSheet'));
const DataResults = React.lazy(() => import('./pages/DataResults'));
const CountryData = React.lazy(() => import('./pages/CountryData'));
const QADashboard = React.lazy(() => import('./pages/QADashboard'));
const MyWork = React.lazy(() => import('./pages/MyWork'));
const SharedWorkbench = React.lazy(() => import('./pages/SharedWorkbench'));
const AuditorOk = React.lazy(() => import('./pages/AuditorOk'));
const TechWorkbench = React.lazy(() => import('./pages/TechWorkbench'));
const ManagerQueue = React.lazy(() => import('./pages/ManagerQueue'));
const About = React.lazy(() => import('./pages/About'));
const TechStack = React.lazy(() => import('./pages/TechStack'));
const SampleWorkflowMap = React.lazy(() => import('./pages/SampleWorkflowMap'));
const LabMethods = React.lazy(() => import('./pages/admin/LabMethods'));
const LegacyImport = React.lazy(() => import('./pages/admin/LegacyImport'));
const NotFound = React.lazy(() => import('./pages/NotFound'));
const ScanPage = React.lazy(() => import('./pages/ScanPage'));
const HelpCentre = React.lazy(() => import('./pages/help/HelpCentre'));
const FAQPage = React.lazy(() => import('./pages/help/FAQPage'));
const ArticleReader = React.lazy(() => import('./pages/help/ArticleReader'));
const TopicExplorer = React.lazy(() => import('./pages/help/TopicExplorer'));
const AdminHelpEditor = React.lazy(() => import('./pages/help/AdminHelpEditor'));
const ActivateAccount = React.lazy(() => import('./pages/auth/ActivateAccount'));
const ResetPassword = React.lazy(() => import('./pages/auth/ResetPassword'));

const LazyFallback = () => (
    <div className="flex items-center justify-center min-h-[50vh] p-8">
        <div className="flex flex-col items-center gap-3 text-sf-primary">
            <Loader2 className="w-8 h-8 animate-spin" />
            <span className="text-xs font-bold text-sf-muted uppercase tracking-widest">Loading View...</span>
        </div>
    </div>
);

import { useTheme } from './context/ThemeContext';
import { useLanguage } from './context/LanguageContext';
import { useAuth } from './context/AuthContext';
import { SyncProvider } from './context/SyncContext';
import { HelpProvider } from './context/HelpContext';
import { Header } from './components/Header';
import Footer from './components/Footer';
import { MobileHeader } from './components/mobile/MobileHeader';
import { MobileNavBar } from './components/mobile/MobileNavBar';
import { MobileMoreSheet } from './components/mobile/MobileMoreSheet';
import { SyncCentreModal } from './components/mobile/SyncCentreModal';
import { ContextHelpDrawer } from './components/help/ContextHelpDrawer';
import { AppearancePreviewNotice } from './components/appearance/AppearancePreviewNotice';

// --- Layout Component ---
const Layout = ({ children }) => {
    const location = useLocation();
    const { user } = useAuth();
    const { t } = useLanguage();
    const { theme, darkMode } = useTheme();
    const [isSidebarOpen, setIsSidebarOpen] = React.useState(false);
    const [isMoreSheetOpen, setIsMoreSheetOpen] = React.useState(false);

    // Determine site logo: custom lab logo or official SoilFER LIMS brand logo (light/dark)
    const isCustomLogo = theme?.logoUrl && !theme.logoUrl.includes('/assets/img/soilfer-logo') && !theme.logoUrl.includes('/assets/img/logo') && !theme.logoUrl.endsWith('/logo.png') && !theme.logoUrl.includes('fao_logo');
    const defaultSiteLogo = darkMode ? '/assets/img/logo-dark.png' : '/assets/img/logo-light.png';
    const siteLogo = isCustomLogo ? theme.logoUrl : defaultSiteLogo;
    const [sidebarCollapsed, setSidebarCollapsed] = React.useState(() => {
        const saved = localStorage.getItem('sidebar-collapsed');
        if (saved !== null) return saved === 'true';
        return location.pathname === '/workbench';
    });

    const toggleCollapse = () => {
        setSidebarCollapsed(prev => {
            const next = !prev;
            try { localStorage.setItem('sidebar-collapsed', String(next)); } catch { }
            return next;
        });
    };

    // A laboratory on the simple version gets the short menu.
    const labMode = useLabMode();
    // CANONICAL LABORATORY JOURNEY ORDER (#115)
    const navItems = buildNavItems(user, t, {
        LayoutDashboard, Package, TestTube2, ClipboardList, Beaker, ShieldAlert,
        FileText, Activity, Monitor, FileSpreadsheet, Table, User, Settings, Info
    }, { simple: Boolean(labMode?.simple) });

    const sidebarWidth = sidebarCollapsed ? 'w-16' : 'w-64';
    const marginClass = sidebarCollapsed ? 'md:ml-16' : 'md:ml-64';

    return (
        <div className="flex h-screen bg-sf-canvas overflow-hidden text-sf-text font-sans">
            {/* Mobile Overlay */}
            {isSidebarOpen && (
                <div
                    className="fixed inset-0 bg-black/60 z-40 md:hidden backdrop-blur-sm"
                    onClick={() => setIsSidebarOpen(false)}
                />
            )}

            {/* Sidebar */}
            <aside className={`
                ${sidebarWidth} bg-[var(--sf-sidebar)] text-[var(--sf-side-text)] flex flex-col fixed h-full z-50 transition-all duration-300 border-r border-black/20 shadow-md font-sans
                ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
            `}>
                <div className="h-16 flex items-center justify-between px-4 border-b border-white/10">
                    {sidebarCollapsed ? (
                        <img 
                            src="/assets/img/soilfer-logo-white.png" 
                            alt="SoilFER" 
                            className="h-8 w-8 object-contain mx-auto" 
                            onError={(e) => { e.target.onerror = null; e.target.src = '/assets/img/soilfer-logo.png'; }}
                        />
                    ) : (
                        <img 
                            src={isCustomLogo ? theme.logoUrl : '/assets/img/logo-dark.png'} 
                            alt="SoilFER LIMS" 
                            className="h-10 w-auto object-contain transition-all duration-200" 
                            onError={(e) => { e.target.onerror = null; e.target.src = '/assets/img/logo-dark.png'; }} 
                        />
                    )}
                    <button className="md:hidden p-2 text-[var(--sf-side-muted)] hover:text-[var(--sf-side-text)]" onClick={() => setIsSidebarOpen(false)}>
                        <X size={20} />
                    </button>
                </div>
                <nav className={`flex-1 ${sidebarCollapsed ? 'p-2' : 'p-3'} space-y-1 overflow-y-auto sidebar-scroll`}>
                    {navItems.map((item) => {
                        const isActive = isNavItemActive(item, location.pathname);
                        return (
                            <Link
                                key={item.path}
                                to={item.path}
                                aria-current={isActive ? 'page' : undefined}
                                data-tour={`nav-${item.path === '/' ? 'dashboard' : item.path.replace('/', '')}`}
                                onClick={() => setIsSidebarOpen(false)}
                                className={`flex items-center ${sidebarCollapsed ? 'justify-center px-2' : 'gap-3 px-3.5'} py-2.5 rounded-lg text-sm transition-all ${
                                    isActive
                                        ? 'bg-[var(--sf-side-active)] text-[var(--sf-side-text)] font-semibold shadow-[inset_3px_0_0_var(--sf-primary)]'
                                        : 'text-[var(--sf-side-muted)] hover:text-[var(--sf-side-text)] hover:bg-[var(--sf-side-active)]/60'
                                }`}
                                title={sidebarCollapsed ? item.label : undefined}
                            >
                                <item.icon size={19} className={isActive ? 'text-[var(--sf-primary)]' : 'text-[var(--sf-side-muted)]'} />
                                {!sidebarCollapsed && <span className="font-medium truncate">{item.label}</span>}
                            </Link>
                        );
                    })}
                </nav>
                {/* Collapse toggle (desktop only) */}
                <div className="hidden md:block border-t border-white/10 p-2">
                    <button
                        onClick={toggleCollapse}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-[var(--sf-side-muted)] hover:text-[var(--sf-side-text)] hover:bg-[var(--sf-side-active)]/50 transition-all text-xs font-semibold"
                        title={sidebarCollapsed ? t('nav.expandSidebar', 'Expand sidebar') : t('nav.collapseSidebar', 'Collapse sidebar')}
                    >
                        {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <><PanelLeftClose size={18} /><span>{t('nav.collapse', 'Collapse')}</span></>}
                    </button>
                </div>
                {/* Decorative Soil-Band Branding (Signature Identity) */}
                <div className="sf-soil-bands w-full" aria-hidden="true" />
            </aside>

            <div className="flex-1 flex flex-col min-w-0">
                {/* Desktop Top Header (hidden on mobile) */}
                <div className="hidden md:block">
                    <Header onMenuClick={() => setIsSidebarOpen(true)} />
                </div>

                {/* Mobile Top Header (hidden on desktop) */}
                <MobileHeader onMenuClick={() => setIsMoreSheetOpen(true)} />

                <main className="flex-1 overflow-auto bg-sf-canvas md:ml-0 pt-14 md:pt-16 mt-0">
                    <div className={`p-3 md:p-8 ${marginClass} transition-all duration-300 min-h-[calc(100vh-8rem)] pb-24 md:pb-8`}>
                        {children}
                    </div>
                    <div className={`${marginClass} hidden md:block`}>
                        <Footer />
                    </div>
                </main>

                {/* Mobile Bottom Navigation Bar (hidden on desktop) */}
                <MobileNavBar onMoreClick={() => setIsMoreSheetOpen(true)} />

                {/* Mobile Full-Height Drawer (hidden on desktop) */}
                <MobileMoreSheet isOpen={isMoreSheetOpen} onClose={() => setIsMoreSheetOpen(false)} />

                {/* Laboratory Sync Centre Modal */}
                <SyncCentreModal />
            </div>
        </div>
    );
};

import ForcePasswordChangeModal from './components/ForcePasswordChangeModal';
import SessionKeeper from './components/auth/SessionKeeper';

import { NotificationProvider } from './context/NotificationContext';
import NotificationDrawer from './components/NotificationDrawer';

const RequireAuth = ({ children, permission, requiredRole, bare = false }) => {
    const { user, hasPermission } = useAuth();
    const location = useLocation();

    if (!user) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    // Global intercept for password change
    if (user.mustChangePassword) {
        return (
            <NotificationProvider>
                <SyncProvider>
                    <HelpProvider>
                        <ForcePasswordChangeModal />
                        <div className="filter blur-sm pointer-events-none select-none h-screen overflow-hidden">
                            <Layout>
                                <React.Suspense fallback={<LazyFallback />}>
                                    {children}
                                </React.Suspense>
                            </Layout>
                        </div>
                    </HelpProvider>
                </SyncProvider>
            </NotificationProvider>
        );
    }

    // Role/Permission Check
    if (permission && !hasPermission(permission)) {
        return <Navigate to="/" replace />;
    }

    if (requiredRole && user.role !== requiredRole && user.role !== 'SUPER_ADMIN') {
        return <Navigate to="/" replace />;
    }

    return (
        <NotificationProvider>
            <SyncProvider>
                <HelpProvider>
                    {bare ? (
                        // Full-screen pages such as the first-run setup wizard: no side menu.
                        <>
                            <React.Suspense fallback={<LazyFallback />}>
                                {children}
                            </React.Suspense>
                            <ContextHelpDrawer />
                        </>
                    ) : (
                        <Layout>
                            <React.Suspense fallback={<LazyFallback />}>
                                {children}
                            </React.Suspense>
                            <NotificationDrawer />
                            <ContextHelpDrawer />
                        </Layout>
                    )}
                </HelpProvider>
            </SyncProvider>
        </NotificationProvider>
    );
};

function App() {
    return (
        <>
            <AppearancePreviewNotice />
            <SessionKeeper />
            <Routes>
                <Route path="/login" element={<Login />} />
                <Route path="/activate" element={<React.Suspense fallback={<LazyFallback />}><ActivateAccount /></React.Suspense>} />
                <Route path="/reset-password" element={<React.Suspense fallback={<LazyFallback />}><ResetPassword /></React.Suspense>} />
                <Route path="/" element={<RequireAuth><Dashboard /></RequireAuth>} />
                <Route path="/samples" element={<RequireAuth><Samples /></RequireAuth>} />
                <Route path="/samples/:id" element={<RequireAuth><SampleDetail /></RequireAuth>} />
                <Route path="/scan" element={<RequireAuth><React.Suspense fallback={<LazyFallback />}><ScanPage /></React.Suspense></RequireAuth>} />
                <Route path="/samples/:id/map" element={<RequireAuth><React.Suspense fallback={<div className="h-screen flex items-center justify-center">Loading...</div>}><SampleWorkflowMap /></React.Suspense></RequireAuth>} />
                <Route path="/workflow-map" element={<RequireAuth><React.Suspense fallback={<div className="h-screen flex items-center justify-center">Loading...</div>}><SampleWorkflowMap /></React.Suspense></RequireAuth>} />

                {/* Restricted Routes */}
                <Route path="/my-work" element={<RequireAuth permission="ENTER_RESULTS"><MyWork /></RequireAuth>} />
                {/* Simple version: the manager and the analysts share this page; the server decides who may do what. */}
                <Route path="/shared-workbench" element={<RequireAuth><SharedWorkbench /></RequireAuth>} />
                <Route path="/auditor-ok" element={<RequireAuth><AuditorOk /></RequireAuth>} />
                <Route path="/workbench" element={<RequireAuth permission="ENTER_RESULTS"><TechWorkbench /></RequireAuth>} />
                <Route path="/manager-queue" element={<RequireAuth permission="APPROVE_RESULTS"><ManagerQueue /></RequireAuth>} />
                <Route path="/reception" element={<RequireAuth permission="RECEIVE_SAMPLE"><Reception /></RequireAuth>} />
                <Route path="/reception/field-check" element={<RequireAuth permission="RECEIVE_SAMPLE"><FieldCheck /></RequireAuth>} />

                <Route path="/inventory" element={<RequireAuth permission="VIEW_INVENTORY"><Inventory /></RequireAuth>} />
                <Route path="/equipment" element={<RequireAuth permission="VIEW_EQUIPMENT"><Equipment /></RequireAuth>} />
                <Route path="/users" element={<RequireAuth permission="MANAGE_USERS"><Users /></RequireAuth>} />
                <Route path="/projects" element={<RequireAuth permission="VIEW_PROJECTS"><Projects /></RequireAuth>} />
                <Route path="/projects/:projectId" element={<RequireAuth permission="VIEW_PROJECTS"><ProjectWorkspace /></RequireAuth>} />

                <Route path="/admin" element={<RequireAuth permission="MANAGE_ANALYSES"><AdminPanel /></RequireAuth>} />
                <Route path="/admin/methods" element={<RequireAuth permission="MANAGE_ANALYSES"><LabMethods /></RequireAuth>} />
                <Route path="/lab-methods" element={<RequireAuth permission="MANAGE_ANALYSES"><LabMethods /></RequireAuth>} />
                <Route path="/admin/audit" element={<RequireAuth permission="VIEW_AUDIT"><AuditLogs /></RequireAuth>} />
                <Route path="/admin/labs" element={<RequireAuth permission="MANAGE_USERS"><LabManagement /></RequireAuth>} />
                <Route path="/lab-policies" element={<RequireAuth permission="VIEW_LAB_POLICIES"><LabPoliciesPage /></RequireAuth>} />
                <Route path="/setup" element={<RequireAuth permission="MANAGE_BRANDING"><SetupReadiness /></RequireAuth>} />
                <Route path="/setup/wizard" element={<RequireAuth permission="MANAGE_BRANDING" bare><SetupWizard /></RequireAuth>} />
                <Route path="/setup/practice" element={<RequireAuth permission="MANAGE_BRANDING" bare><SetupPractice /></RequireAuth>} />
                <Route path="/admin/legacy-import" element={<RequireAuth permission="RECEIVE_SAMPLE"><LegacyImport /></RequireAuth>} />

                {/* General Access */}
                <Route path="/datasheet" element={<RequireAuth><DataSheet /></RequireAuth>} />
                <Route path="/maps" element={<RequireAuth><CountryData /></RequireAuth>} />
                <Route path="/qa" element={<RequireAuth permission="VIEW_AUDIT"><QADashboard /></RequireAuth>} />
                <Route path="/spectral-library" element={<RequireAuth><SpectralLibrary /></RequireAuth>} />
                <Route path="/spectral" element={<RequireAuth><SpectralLibrary /></RequireAuth>} />
                <Route path="/data-results" element={<RequireAuth><DataResults /></RequireAuth>} />

                <Route path="/result-reports" element={<RequireAuth><ResultReports /></RequireAuth>} />
                <Route path="/reports" element={<Navigate to="/result-reports" replace />} />
                <Route path="/report/:token" element={<React.Suspense fallback={<LazyFallback />}><PublicReport /></React.Suspense>} />
                <Route path="/profile" element={<RequireAuth><Profile /></RequireAuth>} />

                {/* Public Institutional & Technical Architecture Routes */}
                <Route path="/about" element={<React.Suspense fallback={<LazyFallback />}><About /></React.Suspense>} />
                <Route path="/techstack" element={<React.Suspense fallback={<LazyFallback />}><TechStack /></React.Suspense>} />
                <Route path="/tech-stack" element={<React.Suspense fallback={<LazyFallback />}><TechStack /></React.Suspense>} />
                <Route path="/credits" element={<React.Suspense fallback={<LazyFallback />}><TechStack /></React.Suspense>} />

                {/* Help Centre & Knowledge Base Routes (Publicly accessible with server-side visibility filtering) */}
                <Route path="/help" element={<React.Suspense fallback={<LazyFallback />}><HelpCentre /></React.Suspense>} />
                <Route path="/help/faq" element={<React.Suspense fallback={<LazyFallback />}><FAQPage /></React.Suspense>} />
                <Route path="/faq" element={<Navigate to="/help/faq" replace />} />
                <Route path="/help/articles/:articleId" element={<React.Suspense fallback={<LazyFallback />}><ArticleReader /></React.Suspense>} />
                <Route path="/help/topics/:topicId" element={<React.Suspense fallback={<LazyFallback />}><TopicExplorer /></React.Suspense>} />
                <Route path="/admin/help" element={<RequireAuth permission="HELP_EDIT_LAB"><React.Suspense fallback={<LazyFallback />}><AdminHelpEditor /></React.Suspense></RequireAuth>} />

                {/* Catch-All 404 Route */}
                <Route path="*" element={<React.Suspense fallback={<LazyFallback />}><NotFound /></React.Suspense>} />
            </Routes>
        </>
    );
}

export default App;
