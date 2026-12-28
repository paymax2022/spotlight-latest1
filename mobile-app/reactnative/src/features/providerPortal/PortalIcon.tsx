// The lucide glyph for a provider type. Lives apart from portals.ts, which stays
// free of React Native imports so node:test can run it.

import type { LucideIcon } from 'lucide-react-native';
import Bike from 'lucide-react-native/icons/bike';
import Building2 from 'lucide-react-native/icons/building-complex';
import Bus from 'lucide-react-native/icons/bus';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Car from 'lucide-react-native/icons/car';
import FlaskConical from 'lucide-react-native/icons/flask-conical';
import HeartHandshake from 'lucide-react-native/icons/heart-handshake';
import KeyRound from 'lucide-react-native/icons/key-round';
import PawPrint from 'lucide-react-native/icons/paw-print';
import Pill from 'lucide-react-native/icons/pill';
import ShoppingBag from 'lucide-react-native/icons/shopping-bag';
import Stethoscope from 'lucide-react-native/icons/stethoscope';
import Users from 'lucide-react-native/icons/users';
import UtensilsCrossed from 'lucide-react-native/icons/utensils-crossed';
import type { ProviderType } from './gate';

const ICONS: Record<ProviderType, LucideIcon> = {
  doctor: Stethoscope,
  vet: PawPrint,
  pharmacy: Pill,
  lab: FlaskConical,
  restaurant: UtensilsCrossed,
  rider: Bike,
  driver: Car,
  marketplace_seller: ShoppingBag,
  event_organiser: CalendarDays,
  estate_manager: Building2,
  property_manager: KeyRound,
  association_creator: Users,
  crowdfunding_creator: HeartHandshake,
  bus_owner: Bus,
};

export function PortalIcon({ type, size = 20, color, strokeWidth = 2 }: {
  type: ProviderType;
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  const Icon = ICONS[type];
  if (!Icon) return null;
  return <Icon size={size} color={color} strokeWidth={strokeWidth} />;
}
