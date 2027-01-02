// Signature Studio storefront kit (spec §6). Screens in app/film-academy/** import these
// names from '@/features/filmAcademy/components'. One part per file keeps a screen's diff
// readable and lets a component be imported directly when a screen wants only one.
// Values (colour, size, metric) come from '@/features/filmAcademy/studio', never from the
// app-wide token scales — that substitution is what let the screens drift from the design.
export { Button } from './Button';
export { StickyBar } from './StickyBar';
export { Chip } from './Chip';
export { StatePill } from './StatePill';
export { Tile } from './Tile';
export { Photo } from './Photo';
export { CohortCard } from './CohortCard';
export { CraftTile } from './CraftTile';
export { OfferBanner } from './OfferBanner';
export { Notice } from './Notice';
export { RowItem } from './RowItem';
export { ListRow } from './ListRow';
export { SectionRow } from './SectionRow';
export { Spacer } from './Spacer';
export { StudioHeader, BrandLockup } from './StudioHeader';
export { ProgressMeter } from './ProgressMeter';
export { ChoiceRow } from './ChoiceRow';
export { CheckRow } from './CheckRow';
export { ResultState } from './ResultState';
export { EmptyState } from './EmptyState';
