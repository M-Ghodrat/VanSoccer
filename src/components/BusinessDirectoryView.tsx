import React, { useMemo, useState } from 'react';
import {
  Briefcase,
  ExternalLink,
  MapPin,
  Phone,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  getPlayerBusinesses,
  normalizeSafeHttpUrl,
  normalizeSafeImageUrl,
  PlayerBusinessInfo,
  PlayerProfile,
} from '../types';
import { formatPhoneNumber } from '../utils/phone';
import { isTestPlayerUid } from '../utils/testPlayers';

interface BusinessDirectoryViewProps {
  players: PlayerProfile[];
  currentUserId: string;
  onManageMyBusiness: () => void;
}

interface DirectoryListing {
  key: string;
  ownerUid: string;
  ownerName: string;
  businessName: string;
  category: string;
  tagline: string;
  phone: string;
  phoneHref: string;
  website: string;
  websiteLabel: string;
  address: string;
  logoUrl: string;
  isMine: boolean;
}

type SortView = 'category' | 'az';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'B';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getWebsiteHostLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return 'Website';
  }
}

function toTelHref(phone: string): string {
  const digits = phone.replace(/[^0-9+]/g, '');
  return digits ? `tel:${digits}` : '';
}

const BusinessLogo: React.FC<{ logoUrl: string; name: string }> = ({ logoUrl, name }) => {
  const [failed, setFailed] = useState(false);

  if (!logoUrl || failed) {
    return (
      <div
        className="w-10 h-10 rounded-lg border border-slate-200 bg-slate-100 text-slate-600 font-display font-bold text-xs flex items-center justify-center shrink-0 select-none"
        aria-hidden="true"
      >
        {getInitials(name)}
      </div>
    );
  }

  return (
    <img
      src={logoUrl}
      alt={`${name} logo`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-10 h-10 rounded-lg border border-slate-200 bg-white object-contain p-0.5 shrink-0"
    />
  );
};

export const BusinessDirectoryView: React.FC<BusinessDirectoryViewProps> = ({
  players,
  currentUserId,
  onManageMyBusiness,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [viewMode, setViewMode] = useState<SortView>('category');

  const listings = useMemo<DirectoryListing[]>(() => {
    const items: DirectoryListing[] = [];

    for (const player of players) {
      if (isTestPlayerUid(player.uid)) continue;
      const publicBusinesses = getPlayerBusinesses(player).filter(
        (b: PlayerBusinessInfo) => b.allowPromotion !== false
      );
      if (publicBusinesses.length === 0) continue;

      const ownerName = `${player.firstName} ${player.lastName}`.trim();
      for (let i = 0; i < publicBusinesses.length; i++) {
        const biz = publicBusinesses[i];
        const safeWebsite = biz.website ? normalizeSafeHttpUrl(biz.website) : '';
        const safeLogo = biz.logoUrl ? normalizeSafeImageUrl(biz.logoUrl) : '';
        const formattedPhone = formatPhoneNumber(biz.phone || '');
        items.push({
          key: `${player.uid}_${biz.id || i}`,
          ownerUid: player.uid,
          ownerName,
          businessName: biz.businessName.trim(),
          category: (biz.category || '').trim() || 'General',
          tagline: (biz.tagline || '').trim(),
          phone: formattedPhone,
          phoneHref: toTelHref(formattedPhone),
          website: safeWebsite,
          websiteLabel: safeWebsite ? getWebsiteHostLabel(safeWebsite) : '',
          address: (biz.address || '').trim(),
          logoUrl: safeLogo,
          isMine: player.uid === currentUserId,
        });
      }
    }

    return items.sort((a, b) => a.businessName.localeCompare(b.businessName));
  }, [players, currentUserId]);

  const categoriesWithCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of listings) {
      counts.set(item.category, (counts.get(item.category) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [listings]);

  const filteredListings = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    return listings.filter((item) => {
      if (selectedCategory !== 'All' && item.category !== selectedCategory) {
        return false;
      }
      if (!term) return true;
      return (
        item.businessName.toLowerCase().includes(term) ||
        item.category.toLowerCase().includes(term) ||
        item.ownerName.toLowerCase().includes(term) ||
        item.tagline.toLowerCase().includes(term) ||
        item.address.toLowerCase().includes(term) ||
        item.phone.toLowerCase().includes(term)
      );
    });
  }, [listings, selectedCategory, searchQuery]);

  const groupedSections = useMemo(() => {
    const groups = new Map<string, DirectoryListing[]>();
    for (const item of filteredListings) {
      const groupKey =
        viewMode === 'category'
          ? item.category
          : /^[a-z]/i.test(item.businessName)
            ? item.businessName[0].toUpperCase()
            : '#';
      const bucket = groups.get(groupKey) || [];
      bucket.push(item);
      groups.set(groupKey, bucket);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [filteredListings, viewMode]);

  const hasFilters = selectedCategory !== 'All' || searchQuery.trim().length > 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Business Directory
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-mono-tabular">
              {listings.length} {listings.length === 1 ? 'listing' : 'listings'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">
              {categoriesWithCounts.length}{' '}
              {categoriesWithCounts.length === 1 ? 'category' : 'categories'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Club member services &amp; local businesses</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onManageMyBusiness}
          className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-auto transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          List Your Business
        </button>
      </div>

      {listings.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <Briefcase className="w-8 h-8 text-slate-400 mx-auto" />
          <h2 className="font-display text-xl font-bold text-slate-900">
            No Club Businesses Listed Yet
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Support fellow teammates by listing your business or service in your Profile with
            directory promotion enabled.
          </p>
          <button
            type="button"
            onClick={onManageMyBusiness}
            className="mt-2 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Your Business
          </button>
        </div>
      ) : (
        <>
          {/* Search & View Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search business, category, service, or member..."
                aria-label="Search club business directory"
                className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-300 bg-white text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start sm:self-auto shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('category')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'category'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                By Category
              </button>
              <button
                type="button"
                onClick={() => setViewMode('az')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  viewMode === 'az'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                A–Z
              </button>
            </div>
          </div>

          {/* Interactive Category Filter Row */}
          {categoriesWithCounts.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('All')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategory === 'All'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                All <span className="font-mono-tabular opacity-80">({listings.length})</span>
              </button>
              {categoriesWithCounts.map(([cat, count]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {cat} <span className="font-mono-tabular opacity-80">({count})</span>
                </button>
              ))}
            </div>
          )}

          {/* Yellow Pages Compact Directory List */}
          {filteredListings.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2.5">
              <p className="text-sm font-medium text-slate-700">
                No businesses match your current search or category filter.
              </p>
              {hasFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory('All');
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {groupedSections.map(([sectionTitle, sectionItems]) => (
                <section
                  key={sectionTitle}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden"
                >
                  <div className="px-4 py-2.5 bg-amber-50/70 border-b border-amber-200/70 flex items-center justify-between gap-2">
                    <h2 className="font-display text-sm sm:text-base font-bold text-slate-900 tracking-tight">
                      {sectionTitle}
                    </h2>
                    <span className="text-xs font-mono-tabular text-slate-500">
                      {sectionItems.length}{' '}
                      {sectionItems.length === 1 ? 'business' : 'businesses'}
                    </span>
                  </div>

                  <ul className="divide-y divide-slate-100">
                    {sectionItems.map((item) => (
                      <li
                        key={item.key}
                        className="px-4 py-3 hover:bg-slate-50/80 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <BusinessLogo logoUrl={item.logoUrl} name={item.businessName} />

                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-sm font-semibold text-slate-900 truncate max-w-full">
                                {item.businessName}
                              </span>
                              <span className="text-xs text-slate-500">
                                {viewMode === 'az' ? `${item.category} · ` : ''}
                                {item.ownerName}
                                {item.isMine ? ' (You)' : ''}
                              </span>
                            </div>

                            {item.tagline && (
                              <p className="text-xs text-slate-600 line-clamp-1">
                                {item.tagline}
                              </p>
                            )}

                            {item.address && (
                              <div className="text-xs text-slate-500 flex items-center gap-1 min-w-0">
                                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate">{item.address}</span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Direct Contact Actions */}
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 sm:gap-4 pl-13 sm:pl-0 shrink-0 text-xs">
                          {item.phone && item.phoneHref && (
                            <a
                              href={item.phoneHref}
                              className="inline-flex items-center gap-1.5 font-mono-tabular font-semibold text-slate-800 hover:text-emerald-700 whitespace-nowrap transition-colors"
                            >
                              <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              {item.phone}
                            </a>
                          )}

                          {item.website && (
                            <a
                              href={item.website}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:text-emerald-800 hover:underline whitespace-nowrap"
                              title={item.website}
                            >
                              <span className="max-w-[150px] truncate">{item.websiteLabel}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}

                          {!item.phone && !item.website && (
                            <span className="text-slate-400">Ask member for contact</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
