// Wave 1 #15: the phone menu offers the shared workbench and the auditor's OK on
// the simple version, and people who only read get no Workbench tab.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('../../../client/node_modules/react');
const { renderToString } = require('../../../client/node_modules/react-dom/server');
const esbuild = require('../../../client/node_modules/esbuild');
const root = path.resolve(__dirname, '../../../client/src');

function render(file, exportName, user, simple, props = {}) {
    const cache = new Map();
    const Empty = () => null;
    const Link = ({ children, to, ...rest }) => React.createElement('a', { href: to, 'data-testid': rest['data-testid'] }, children);
    function load(relative) {
        if (cache.has(relative)) return cache.get(relative);
        const module = { exports: {} }; cache.set(relative, module.exports);
        const source = fs.readFileSync(path.join(root, relative), 'utf8');
        vm.runInNewContext(esbuild.transformSync(source, { loader: relative.endsWith('.jsx') ? 'jsx' : 'js', format: 'cjs' }).code, {
            module, exports: module.exports, console,
            require(name) {
                if (name === 'react') return React;
                if (name === 'react-router-dom') return { Link, useLocation: () => ({ pathname: '/' }), useNavigate: () => () => {} };
                if (name === 'lucide-react') return new Proxy({}, { get: () => Empty });
                if (name === 'clsx') return (...values) => values.filter(Boolean).join(' ');
                if (name.endsWith('AuthContext')) return { useAuth: () => ({ user, hasPermission: () => false, logout() {} }) };
                if (name.endsWith('LabModeContext')) return { useLabMode: () => ({ simple }) };
                if (name.endsWith('LanguageContext')) return { useLanguage: () => ({ t: (key, fallback) => fallback ?? key }) };
                if (name.endsWith('SyncContext')) return { useSync: () => ({ openSyncCentre() {}, pendingCount: 0, conflictCount: 0, isOnline: true }) };
                if (name.endsWith('navigationConfig')) return load('navigationConfig.js');
                if (name.endsWith('useLabNames')) return { __esModule: true, default: () => id => id };
                return new Proxy({ __esModule: true, default: Empty }, { get: (target, key) => target[key] ?? Empty });
            }
        });
        return module.exports;
    }
    return renderToString(React.createElement(load(file)[exportName], props));
}
const sheet = (user, simple) => render('components/mobile/MobileMoreSheet.jsx', 'MobileMoreSheet', user, simple, { isOpen: true, onClose() {} });
const bar = (user, simple = false) => render('components/mobile/MobileNavBar.jsx', 'MobileNavBar', user, simple, { onMoreClick() {} });

test('simple version: the phone menu has the shared workbench and the auditor\'s OK for the right people', () => {
    const manager = sheet({ role: 'LAB_MANAGER', labId: 'LAB-1' }, true);
    expect(manager).toContain('href="/shared-workbench"');
    expect(manager).toContain('href="/auditor-ok"');
    const analyst = sheet({ role: 'LAB_TECHNICIAN', labId: 'LAB-1' }, true);
    expect(analyst).toContain('href="/shared-workbench"');
    expect(analyst).not.toContain('href="/auditor-ok"');
    const auditor = sheet({ role: 'AUDIT_USER', labId: 'LAB-1' }, true);
    expect(auditor).toContain('href="/auditor-ok"');
    expect(auditor).not.toContain('href="/shared-workbench"');
});

test('full version: neither simple-version link appears on the phone', () => {
    for (const role of ['LAB_MANAGER', 'LAB_TECHNICIAN', 'AUDIT_USER']) {
        const html = sheet({ role, labId: 'LAB-1' }, false);
        expect(html).not.toContain('href="/shared-workbench"');
        expect(html).not.toContain('href="/auditor-ok"');
    }
});

test('people who only read get their reports in the bottom bar, not a Workbench tab', () => {
    for (const role of ['VIEWER', 'EXTERNAL_VIEWER', 'MASTER_USER']) {
        const html = bar({ role });
        expect(html).not.toContain('href="/workbench"');
        expect(html).toContain('href="/result-reports"');
    }
    expect(bar({ role: 'LAB_TECHNICIAN' })).toContain('href="/workbench"');
    expect(bar({ role: 'LAB_MANAGER' })).toContain('href="/manager-queue"');
});
