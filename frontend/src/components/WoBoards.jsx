import { NavLink } from 'react-router-dom';
import NavIcon from '../layout/navIcons';
import { tr, msg } from '../lib/i18n.jsx';
import './WoBoards.css';

// The three kinds of work order under the one BPL WO entry in the menu
// (layout/navModel.js): BPL's (/tasks), property management's
// (/maintenance) and Marketing's (/marketing-wo). Each keeps its own
// address, so links in notifications and on phones still open it; this
// switch, at the top of each, moves between them.
const BOARDS = [
  { to: '/tasks', label: msg('BPL'), icon: 'toolbox' },
  { to: '/maintenance', label: msg('Property Mgmt.'), icon: 'gear' },
  { to: '/marketing-wo', label: msg('Marketing'), icon: 'megaphone' }
];

export default function WoBoards() {
  return (
    <nav className="wob-tabs" aria-label={tr('Work orders')}>
      {BOARDS.map((b) => (
        <NavLink key={b.to} to={b.to} className={({ isActive }) => 'wob-tab' + (isActive ? ' is-on' : '')}>
          <NavIcon name={b.icon} />
          <span>{tr(b.label)}</span>
        </NavLink>
      ))}
    </nav>
  );
}
