/**
 * Canonical Navigation Configuration & Journey Builder (#115)
 *
 * Implements canonical laboratory journey order:
 * 1. Reception / Intake (/reception)
 * 2. Samples Registry (/samples)
 * 3. Technician Work & Workbench (/my-work, /workbench)
 * 4. Manager Task List (/manager-queue)
 * 5. Quality Assurance (/qa)
 * 6. Result Reports (/result-reports)
 * 7. Supporting Modules (Spectral, Inventory, Equipment, Projects, Admin, About)
 */

// Simple mode (a laboratory's own `workflow.mode` setting) shows a shorter menu.
// The pages below are only left out of the menu: nothing is removed, the same
// data is behind both versions, and the full version brings them back at once.
export const SIMPLE_MODE_HIDDEN_PATHS = Object.freeze(['/data-results', '/admin/legacy-import', '/spectral-library', '/inventory', '/admin/labs', '/admin']);

// Wave 1 #15: the desktop menu and the phone menu use the same two rules.
export const showsSharedWorkbench = (user, simple) => Boolean(simple && user?.labId && ['LAB_MANAGER', 'LAB_TECHNICIAN'].includes(user?.role));
export const showsAuditorOk = (user, simple) => Boolean(simple && user?.labId && ['AUDIT_USER', 'LAB_MANAGER'].includes(user?.role));

export function buildNavItems(user, t = (k, d) => d, icons = {}, options = {}) {
    const {
        LayoutDashboard,
        Package,
        TestTube2,
        ClipboardList,
        Beaker,
        ShieldAlert,
        FileText,
        Activity,
        Monitor,
        FileSpreadsheet,
        Table,
        User,
        Settings,
        Info
    } = icons;

    const navItems = [
        { icon: LayoutDashboard, label: t('nav.dashboard', 'Dashboard'), path: '/' },
    ];

    // 1. Projects (placed second after Dashboard for management and oversight roles — #115)
    if (['SUPER_ADMIN', 'MASTER_USER', 'PROJECT_MANAGER', 'LAB_MANAGER', 'AUDIT_USER'].includes(user?.role)) {
        navItems.push({ icon: FileSpreadsheet, label: t('nav.projects', 'Projects'), path: '/projects' });
    }

    // 2. Reception / Intake (Physical receipt and check-in)
    if (['SAMPLE_RECEPTION', 'LAB_MANAGER', 'SUPER_ADMIN'].includes(user?.role)) {
        navItems.push({ icon: Package, label: t('nav.reception', 'Sample Reception'), path: '/reception' });
    }

    // 3. Samples Registry
    navItems.push({ icon: TestTube2, label: t('nav.samples', 'Samples'), path: '/samples' });

    // Simple version only: the manager passes work to one shared workbench and any analyst takes it.
    if (showsSharedWorkbench(user, options.simple)) {
        navItems.push({ icon: ClipboardList, label: t('nav.sharedWorkbench', 'Shared workbench'), path: '/shared-workbench' });
    }

    // 4. Technician Work & Workbench
    if (user?.role === 'LAB_TECHNICIAN') {
        navItems.push({ icon: ClipboardList, label: t('nav.myWork', 'My Work'), path: '/my-work' });
        navItems.push({ icon: Beaker, label: t('nav.workbench', 'Workbench'), path: '/workbench' });
    }

    // 5. Manager Task List (#116, #120)
    if (['LAB_MANAGER', 'SUPER_ADMIN'].includes(user?.role)) {
        navItems.push({ icon: ShieldAlert, label: t('nav.managerQueue', 'Manager Task List'), path: '/manager-queue' });
    }

    // 6. Quality Assurance & Audit view
    if (['AUDIT_USER', 'LAB_MANAGER', 'SUPER_ADMIN'].includes(user?.role)) {
        navItems.push({ icon: ShieldAlert, label: t('nav.qa', 'Quality Assurance'), path: '/qa' });
    }

    // Simple version only: the auditor says yes or no before a report; the manager follows it up.
    if (showsAuditorOk(user, options.simple)) {
        navItems.push({ icon: ShieldAlert, label: t('nav.auditorOk', "Auditor's OK"), path: '/auditor-ok' });
    }

    // 7. Data Results (between QA and Result Reports for authorized roles — #115)
    if (['SUPER_ADMIN', 'PROJECT_MANAGER', 'LAB_MANAGER'].includes(user?.role)) {
        navItems.push({ icon: Table, label: t('nav.dataResults', 'Data Results'), path: '/data-results' });
    }

    // Historical data: the same roles as the RECEIVE_SAMPLE permission that opens the page.
    if (['SUPER_ADMIN', 'MASTER_USER', 'LAB_MANAGER', 'SAMPLE_RECEPTION'].includes(user?.role)) {
        navItems.push({ icon: FileSpreadsheet, label: t('nav.historicalImport', 'Import historical data'), path: '/admin/legacy-import' });
    }

    // 8. Result Reports
    navItems.push({ icon: FileText, label: t('nav.reports', 'Result Reports'), path: '/result-reports' });

    // 9. Supporting Modules (Spectral, Inventory, Equipment, Projects for remaining roles, Management)
    if (user?.role !== 'SAMPLE_RECEPTION') {
        navItems.push({ icon: Activity, label: t('nav.spectral', 'Spectral Library'), path: '/spectral-library' });
    }

    // Inventory — visible to technicians (view-only) + managers + admin
    if (['SUPER_ADMIN', 'LAB_MANAGER', 'LAB_TECHNICIAN', 'MASTER_USER'].includes(user?.role)) {
        navItems.push({ icon: Package, label: t('nav.inventory', 'Inventory'), path: '/inventory' });
    }

    // Equipment — visible to technicians, managers, reception, and audit users
    if (['SUPER_ADMIN', 'LAB_MANAGER', 'LAB_TECHNICIAN', 'SAMPLE_RECEPTION', 'AUDIT_USER'].includes(user?.role)) {
        navItems.push({ icon: Monitor, label: t('nav.equipment', 'Equipment'), path: '/equipment' });
    }

    // Projects for roles where it is not placed second (#115)
    if (['SAMPLE_RECEPTION', 'LAB_TECHNICIAN'].includes(user?.role)) {
        navItems.push({ icon: FileSpreadsheet, label: t('nav.projects', 'Projects'), path: '/projects' });
    }

    if (['SUPER_ADMIN', 'LAB_MANAGER'].includes(user?.role)) {
        navItems.push({ icon: User, label: t('nav.labStaff', 'Laboratory Staff'), path: '/users' });
    }

    if (['SUPER_ADMIN', 'MASTER_USER', 'LAB_MANAGER'].includes(user?.role)) {
        navItems.push({
            icon: Beaker,
            label: user?.role === 'LAB_MANAGER' ? t('nav.myLab', 'My Laboratory') : t('nav.labs', 'Laboratories'),
            path: user?.role === 'LAB_MANAGER' && user?.labId ? `/admin/labs?labId=${user.labId}` : '/admin/labs'
        });
    }

    if (['SUPER_ADMIN', 'LAB_MANAGER'].includes(user?.role)) {
        navItems.push({ icon: Settings, label: t('nav.admin', 'Admin Panel'), path: '/admin', exact: true });
    }

    // The setup check and its wizard stay reachable after the lab has opened.
    if (user?.role === 'LAB_MANAGER' && user?.labId) {
        navItems.push({ icon: ClipboardList, label: t('nav.labSetup', 'Lab setup'), path: '/setup' });
    }
    // A platform administrator makes and sets up the network's laboratories from the same place.
    if (user?.role === 'SUPER_ADMIN' && !user?.labId) {
        navItems.push({ icon: ClipboardList, label: t('nav.labSetup', 'Lab setup'), path: '/setup' });
    }

    // General Information
    if (user) navItems.push({ icon: Settings, label: t('policies.title', 'Policies'), path: '/lab-policies' });
    navItems.push({ icon: Info, label: t('nav.about', 'About SoilFER'), path: '/about' });

    // The short menu is for people who belong to a laboratory that chose the simple version.
    if (options.simple && user?.labId) {
        return navItems.filter(item => !SIMPLE_MODE_HIDDEN_PATHS.includes(item.path.split('?')[0]));
    }
    return navItems;
}

export function isNavItemActive(item, pathname) {
    const path = item.path.split('?')[0];
    const current = pathname.replace(/\/+$/, '') || '/';
    return current === path || (!item.exact && path !== '/' && current.startsWith(path + '/'));
}
