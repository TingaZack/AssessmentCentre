// src/components/common/CohortMap/CohortGeoMap.tsx

import React, { useMemo, useState, useEffect, useRef } from 'react';
import { MapPin, ChevronDown, Search, Maximize, Minimize, DownloadCloud } from 'lucide-react';
import { MapContainer, TileLayer, CircleMarker, Tooltip as LeafletTooltip, ZoomControl, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import type { DashboardLearner } from '../../../types';

// ─── DATA UTILS ──────────────────────────────────────────────────────────────

export const sanitizeSACoords = (rawLat: any, rawLng: any): [number, number] | null => {
    let lat = typeof rawLat === 'number' ? rawLat : parseFloat(rawLat);
    let lng = typeof rawLng === 'number' ? rawLng : parseFloat(rawLng);

    if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) return null;

    if (lat > 10 && lng < 0) {
        const temp = lat; lat = lng; lng = temp;
    }

    if (lat > 20 && lat < 36) lat = -lat;

    if (lat >= -35.5 && lat <= -21.0 && lng >= 15.0 && lng <= 33.5) return [lat, lng];
    return null;
};

export const getLocationString = (l: DashboardLearner): string => {
    const demos = l.demographics || (l as any);
    const provName = String(demos.provinceName || demos.province || '').trim();
    const town = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
    const muni = String(demos.localMunicipality || '').trim();

    if (town && muni) return `${town}, ${muni}, ${provName}`;
    if (town) return `${town}, ${provName}`;
    if (muni) return `${muni}, ${provName}`;
    return provName || 'Not specified';
};

export const extractGeoLevels = (learners: DashboardLearner[]) => {
    const provinces = new Set<string>();
    const districts = new Set<string>();
    const municipalities = new Set<string>();
    const cities = new Set<string>();
    let hasUnspecified = false;

    learners.forEach(l => {
        const demos = l.demographics || (l as any);
        const provName = String(demos.provinceName || demos.province || '').trim();
        if (provName) provinces.add(provName);

        const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
        if (district) districts.add(district);

        const muni = String(demos.localMunicipality || demos.municipality || '').trim();
        if (muni) municipalities.add(muni);

        const city = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
        if (city) cities.add(city);

        if (!provName && !district && !muni && !city) hasUnspecified = true;
    });

    return {
        provinces: Array.from(provinces).sort(),
        districts: Array.from(districts).sort(),
        municipalities: Array.from(municipalities).sort(),
        cities: Array.from(cities).sort(),
        hasUnspecified
    };
};

// ─── DYNAMIC GEOCODING HOOK ─────────────────────────────────────────────────

const geoCache = new Map<string, [number, number]>();
let isGeocoding = false;
const geoQueue: Array<() => Promise<void>> = [];

const processGeoQueue = async () => {
    if (isGeocoding || geoQueue.length === 0) return;
    isGeocoding = true;

    while (geoQueue.length > 0) {
        const task = geoQueue.shift();
        if (task) {
            await task();
            await new Promise(resolve => setTimeout(resolve, 1100));
        }
    }

    isGeocoding = false;
};

const useDynamicGeocoder = (locationsNeedingCoords: string[]) => {
    const [coordsCache, setCoordsCache] = useState<Record<string, [number, number]>>({});
    const isFetchingRef = useRef(false);

    useEffect(() => {
        if (locationsNeedingCoords.length === 0 || isFetchingRef.current) return;

        const fetchCoords = async () => {
            isFetchingRef.current = true;
            const newCache = { ...coordsCache };

            for (const locName of locationsNeedingCoords) {
                if (newCache[locName] || geoCache.has(locName)) {
                    if (geoCache.has(locName)) {
                        newCache[locName] = geoCache.get(locName)!;
                    }
                    continue;
                }

                geoQueue.push(async () => {
                    try {
                        if (geoCache.has(locName)) {
                            newCache[locName] = geoCache.get(locName)!;
                            setCoordsCache({ ...newCache });
                            return;
                        }

                        const response = await fetch(
                            `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(locName + ', South Africa')}&format=json&limit=1`,
                            { headers: { 'Accept-Language': 'en' } }
                        );

                        if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);

                        const data = await response.json();

                        if (data && data.length > 0) {
                            const coords: [number, number] = [parseFloat(data[0].lat), parseFloat(data[0].lon)];
                            geoCache.set(locName, coords);
                            newCache[locName] = coords;
                            setCoordsCache({ ...newCache });
                        }
                    } catch (error) {
                        console.error(`Geocoding failed for ${locName}:`, error);
                    }
                });
            }
            processGeoQueue();
            isFetchingRef.current = false;
        };

        fetchCoords();
    }, [locationsNeedingCoords, coordsCache]);

    return coordsCache;
};

// ─── SEARCHABLE LOCATION DROPDOWN ───────────────────────────────────────────

const SearchableLocationDropdown: React.FC<{
    selected: string | null;
    onSelect: (loc: string | null) => void;
    geoLevels: {
        provinces: string[];
        districts: string[];
        municipalities: string[];
        cities: string[];
        hasUnspecified: boolean;
    };
}> = ({ selected, onSelect, geoLevels }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [search, setSearch] = useState('');
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (ref.current && !ref.current.contains(event.target as Node)) setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const filterFn = (s: string) => s.toLowerCase().includes(search.toLowerCase());

    const filteredProvinces = geoLevels.provinces.filter(filterFn);
    const filteredDistricts = geoLevels.districts.filter(filterFn);
    const filteredMunicipalities = geoLevels.municipalities.filter(filterFn);
    const filteredCities = geoLevels.cities.filter(filterFn);

    const handleSelect = (loc: string | null) => {
        onSelect(loc);
        setSearch('');
        setIsOpen(false);
    };

    const hasResults = filteredProvinces.length > 0 || filteredDistricts.length > 0 || filteredMunicipalities.length > 0 || filteredCities.length > 0;
    const showUnspecified = geoLevels.hasUnspecified && search.toLowerCase().includes('not');

    return (
        <div ref={ref} className="do-map-dropdown">
            <button
                type="button"
                className="do-map-dropdown__trigger"
                onClick={() => setIsOpen(!isOpen)}
            >
                <span className="do-map-dropdown__label">
                    <MapPin size={13} />
                    {selected || 'All Locations'}
                </span>
                <ChevronDown size={13} />
            </button>

            {isOpen && (
                <div className="do-map-dropdown__menu">
                    <div className="do-map-dropdown__search">
                        <Search size={13} />
                        <input
                            type="text"
                            autoFocus
                            placeholder="Search any location level..."
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                        />
                    </div>

                    <div className="do-map-dropdown__list">
                        <button
                            type="button"
                            className={`do-map-dropdown__item ${!selected ? 'is-selected' : ''}`}
                            onClick={() => handleSelect(null)}
                        >
                            🌍 All Locations
                        </button>

                        {filteredProvinces.length > 0 && (
                            <>
                                <div className="do-map-dropdown__group">🏛️ Provinces ({filteredProvinces.length})</div>
                                {filteredProvinces.map(loc => (
                                    <button
                                        key={loc}
                                        type="button"
                                        className={`do-map-dropdown__item ${selected === loc ? 'is-selected' : ''}`}
                                        onClick={() => handleSelect(loc)}
                                    >
                                        {loc}
                                    </button>
                                ))}
                            </>
                        )}

                        {filteredDistricts.length > 0 && (
                            <>
                                <div className="do-map-dropdown__group">🏘️ Districts & Metros ({filteredDistricts.length})</div>
                                {filteredDistricts.map(loc => (
                                    <button
                                        key={loc}
                                        type="button"
                                        className={`do-map-dropdown__item ${selected === loc ? 'is-selected' : ''}`}
                                        onClick={() => handleSelect(loc)}
                                    >
                                        {loc}
                                    </button>
                                ))}
                            </>
                        )}

                        {filteredMunicipalities.length > 0 && (
                            <>
                                <div className="do-map-dropdown__group">🏢 Local Municipalities ({filteredMunicipalities.length})</div>
                                {filteredMunicipalities.map(loc => (
                                    <button
                                        key={loc}
                                        type="button"
                                        className={`do-map-dropdown__item ${selected === loc ? 'is-selected' : ''}`}
                                        onClick={() => handleSelect(loc)}
                                    >
                                        {loc}
                                    </button>
                                ))}
                            </>
                        )}

                        {filteredCities.length > 0 && (
                            <>
                                <div className="do-map-dropdown__group">🏙️ Cities & Towns ({filteredCities.length})</div>
                                {filteredCities.map(loc => (
                                    <button
                                        key={loc}
                                        type="button"
                                        className={`do-map-dropdown__item ${selected === loc ? 'is-selected' : ''}`}
                                        onClick={() => handleSelect(loc)}
                                    >
                                        {loc}
                                    </button>
                                ))}
                            </>
                        )}

                        {showUnspecified && (
                            <button
                                type="button"
                                className={`do-map-dropdown__item ${selected === 'Not specified' ? 'is-selected' : ''}`}
                                onClick={() => handleSelect('Not specified')}
                            >
                                ❓ Not specified
                            </button>
                        )}

                        {!hasResults && !showUnspecified && (
                            <div className="do-map-dropdown__empty">
                                No locations found matching "{search}"
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

// ─── UPDATED MAP CONTROLLER WITH SMART DYNAMIC ZOOM ─────────────────────────

const MapController: React.FC<{
    target: [number, number] | null;
    markers: { lat: number; lng: number }[];
    isFullscreen: boolean;
    targetZoom?: number;
}> = ({ target, markers, isFullscreen, targetZoom }) => {
    const map = useMap();

    useEffect(() => {
        if (target) {
            map.flyTo(target, targetZoom || (isFullscreen ? 10 : 8), { duration: 1.2 });
        } else if (markers.length > 0) {
            const lats = markers.map(m => m.lat);
            const lngs = markers.map(m => m.lng);

            const southWest: [number, number] = [Math.min(...lats), Math.min(...lngs)];
            const northEast: [number, number] = [Math.max(...lats), Math.max(...lngs)];

            if (southWest[0] === northEast[0] && southWest[1] === northEast[1]) {
                map.flyTo(southWest, isFullscreen ? 10 : 8, { duration: 1.2 });
            } else {
                map.flyToBounds([southWest, northEast], {
                    padding: [40, 40],
                    duration: 1.2,
                    maxZoom: isFullscreen ? 10 : 8
                });
            }
        } else {
            map.flyTo([-28.4793, 24.6727], isFullscreen ? 6 : 5, { duration: 1.2 });
        }
    }, [target, markers, isFullscreen, targetZoom, map]);

    return null;
};

// ─── MAIN COHORT GEO MAP COMPONENT ───────────────────────────────────────────

export const CohortGeoMap: React.FC<{
    learners: DashboardLearner[];
    allLearners?: DashboardLearner[];
    selectedLocation: string | null;
    onSelectLocation: (loc: string | null) => void;
    isFullscreen: boolean;
    onToggleFullscreen: (isFs: boolean) => void;
    visibleGeoLevels?: string[];
    onExport?: () => void;
}> = ({ learners, allLearners, selectedLocation, onSelectLocation, isFullscreen, onToggleFullscreen, visibleGeoLevels = ['province', 'district', 'municipality', 'city'], onExport }) => {

    const geoLevels = useMemo(() => extractGeoLevels(allLearners || learners), [allLearners, learners]);
    const geoLevelDep = visibleGeoLevels.sort().join('-');

    const { locationStats, locationsNeedingCoords } = useMemo(() => {
        const stats = new Map<string, { latLngs: [number, number][]; count: number; name: string }>();

        learners.forEach(l => {
            const demos = l.demographics || (l as any);
            const validCoords = sanitizeSACoords(demos.lat, demos.lng);

            let groupName = 'Not specified';

            if (visibleGeoLevels.includes('city')) {
                const city = String(demos.learnerHomeAddress2 || demos.city || demos.town || '').trim();
                if (city) groupName = city;
            }
            if (groupName === 'Not specified' && visibleGeoLevels.includes('municipality')) {
                const muni = String(demos.localMunicipality || demos.municipality || '').trim();
                if (muni) groupName = muni;
            }
            if (groupName === 'Not specified' && visibleGeoLevels.includes('district')) {
                const district = String(demos.districtOrMetro || demos.districtMunicipality || demos.district || '').trim();
                if (district) groupName = district;
            }
            if (groupName === 'Not specified' && visibleGeoLevels.includes('province')) {
                const provName = String(demos.provinceName || demos.province || '').trim();
                if (provName) groupName = provName;
            }

            if (!stats.has(groupName)) stats.set(groupName, { latLngs: [], count: 0, name: groupName });

            const entry = stats.get(groupName)!;
            entry.count++;
            if (validCoords) entry.latLngs.push(validCoords);
        });

        const finalStats: { lat: number, lng: number, count: number, name: string }[] = [];
        const needingCoords: string[] = [];

        stats.forEach(stat => {
            if (stat.latLngs.length > 0) {
                const avgLat = stat.latLngs.reduce((sum, l) => sum + l[0], 0) / stat.latLngs.length;
                const avgLng = stat.latLngs.reduce((sum, l) => sum + l[1], 0) / stat.latLngs.length;
                finalStats.push({ lat: avgLat, lng: avgLng, count: stat.count, name: stat.name });
            } else {
                needingCoords.push(stat.name);
                finalStats.push({ lat: 0, lng: 0, count: stat.count, name: stat.name });
            }
        });

        return { locationStats: finalStats, locationsNeedingCoords: needingCoords };
    }, [learners, geoLevelDep]);

    const dynamicCoords = useDynamicGeocoder(locationsNeedingCoords);

    const finalLocationStats = useMemo(() => {
        return locationStats.map(stat => {
            if (stat.lat === 0 && stat.lng === 0 && dynamicCoords[stat.name]) {
                return { ...stat, lat: dynamicCoords[stat.name][0], lng: dynamicCoords[stat.name][1] };
            }
            return stat;
        }).filter(stat => stat.lat !== 0 && stat.lng !== 0);
    }, [locationStats, dynamicCoords]);

    const targetCoords = useMemo(() => {
        if (!selectedLocation) return null;
        const found = finalLocationStats.find(l => l.name === selectedLocation);
        return found ? [found.lat, found.lng] as [number, number] : null;
    }, [selectedLocation, finalLocationStats]);

    const idealZoom = useMemo(() => {
        if (!selectedLocation) return undefined;
        if (geoLevels.provinces.includes(selectedLocation)) return isFullscreen ? 7 : 6;
        if (geoLevels.districts.includes(selectedLocation)) return isFullscreen ? 9 : 8;
        if (geoLevels.municipalities.includes(selectedLocation)) return isFullscreen ? 10 : 9;
        return isFullscreen ? 12 : 11;
    }, [selectedLocation, geoLevels, isFullscreen]);

    return (
        <div className={`do-panel ${isFullscreen ? 'do-panel--full' : 'do-panel--map'}`}>
            <div className="do-panel__head">
                <h3>
                    <MapPin size={16} />
                    {isFullscreen ? 'Applicant Geo-Concentration · Full Screen' : 'Applicant Geo-Concentration'}
                </h3>

                <div className="do-map-controls">
                    <SearchableLocationDropdown
                        selected={selectedLocation}
                        onSelect={onSelectLocation}
                        geoLevels={geoLevels}
                    />

                    {isFullscreen && onExport && (
                        <button type="button" className="do-btn-export" onClick={onExport}>
                            <DownloadCloud size={15} /> Export Data
                        </button>
                    )}

                    {isFullscreen ? (
                        <button type="button" className="do-btn-exit" onClick={() => onToggleFullscreen(false)}>
                            <Minimize size={15} /> Exit Full Screen
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="do-map__expand"
                            onClick={() => onToggleFullscreen(true)}
                            title="View full screen"
                            aria-label="View map full screen"
                        >
                            <Maximize size={16} />
                        </button>
                    )}
                </div>
            </div>

            <div className="do-map">
                <MapContainer key={isFullscreen ? "fs" : "inline"} center={[-28.4793, 24.6727]} zoom={isFullscreen ? 6 : 5} style={{ height: '100%', width: '100%', zIndex: 1 }} zoomControl={false}>
                    <TileLayer
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                        className="do-map-tiles"
                    />

                    {isFullscreen && <ZoomControl position="bottomleft" />}

                    <MapController
                        target={targetCoords}
                        markers={finalLocationStats}
                        isFullscreen={isFullscreen}
                        targetZoom={idealZoom}
                    />

                    {finalLocationStats.map((loc) => {
                        const isSelected = selectedLocation === loc.name;
                        return (
                            <CircleMarker
                                key={`${loc.name}-${geoLevelDep}`}
                                center={[loc.lat, loc.lng]}
                                radius={isSelected ? Math.max(12, Math.min(35, loc.count * 2.5)) : Math.max(8, Math.min(30, loc.count * 2))}
                                fillColor={isSelected ? "#2563eb" : "#22c55e"}
                                color={isSelected ? "#073f4e" : "#15803d"}
                                weight={isSelected ? 3 : 1}
                                opacity={0.9}
                                fillOpacity={isSelected ? 0.85 : 0.6}
                                eventHandlers={{ click: () => onSelectLocation(isSelected ? null : loc.name) }}
                            >
                                <LeafletTooltip>
                                    <div className="do-map-tooltip">
                                        <strong>{loc.name}</strong>
                                        <span>{loc.count} Learner{loc.count !== 1 ? 's' : ''}</span>
                                        <em className={isSelected ? 'is-clear' : ''}>
                                            {isSelected ? 'Click to clear' : 'Click to filter'}
                                        </em>
                                    </div>
                                </LeafletTooltip>
                            </CircleMarker>
                        );
                    })}
                </MapContainer>
            </div>
        </div>
    );
};