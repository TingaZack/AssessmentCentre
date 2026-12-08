// src/components/common/NotificationBell/NotificationBell.tsx

import React, { useEffect, useState, useRef, useMemo } from 'react';
import { collection, query, where, onSnapshot, doc, updateDoc, writeBatch } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useStore } from '../../../store/useStore';
import { Bell, Check, Info, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import moment from 'moment';
import './NotificationBell.css';

interface NotificationItem {
    id: string;
    source: 'root' | 'subcollection';
    userId?: string;
    recipientId?: string;
    title: string;
    message: string;
    type?: string;
    read: boolean;
    createdAtMs: number;
    link?: string;
}

const resolveTimestampMs = (raw: any): number => {
    if (!raw) return 0;
    if (typeof raw === 'number') return raw;
    if (typeof raw?.toDate === 'function') return raw.toDate().getTime();
    if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
    const parsed = new Date(raw).getTime();
    return Number.isNaN(parsed) ? 0 : parsed;
};

const stripHtmlTags = (html: string): string =>
    String(html || '').replace(/<[^>]*>/g, '').trim();

export const NotificationBell: React.FC = () => {
    const { user } = useStore() as any;
    const navigate = useNavigate();

    const [byUserId, setByUserId] = useState<NotificationItem[]>([]);
    const [byRecipientId, setByRecipientId] = useState<NotificationItem[]>([]);
    const [bySubcollection, setBySubcollection] = useState<NotificationItem[]>([]);
    const [isOpen, setIsOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!user?.uid) {
            setByUserId([]);
            setByRecipientId([]);
            setBySubcollection([]);
            return;
        }

        let isMounted = true;

        const mapDoc = (docSnap: any, source: 'root' | 'subcollection'): NotificationItem => {
            const data = docSnap.data() || {};
            return {
                id: docSnap.id,
                source,
                userId: data.userId,
                recipientId: data.recipientId,
                title: data.title || 'Notification',
                message: stripHtmlTags(data.message || ''),
                type: data.type || 'info',
                read: Boolean(data.read ?? data.isRead ?? false),
                createdAtMs: resolveTimestampMs(data.createdAt || data.timestamp),
                link: data.link || data.route,
            };
        };

        // 1. Root `notifications` where `userId == uid`
        const qUser = query(
            collection(db, 'notifications'),
            where('userId', '==', user.uid)
        );
        const unsubUser = onSnapshot(
            qUser,
            (snapshot) => {
                if (!isMounted) return;
                setByUserId(snapshot.docs.map((d) => mapDoc(d, 'root')));
            },
            (error) => console.warn('NotificationBell (userId) stream handled:', error.message)
        );

        // 2. Root `notifications` where `recipientId == uid`
        const qRecipient = query(
            collection(db, 'notifications'),
            where('recipientId', '==', user.uid)
        );
        const unsubRecipient = onSnapshot(
            qRecipient,
            (snapshot) => {
                if (!isMounted) return;
                setByRecipientId(snapshot.docs.map((d) => mapDoc(d, 'root')));
            },
            (error) => console.warn('NotificationBell (recipientId) stream handled:', error.message)
        );

        // 3. User subcollection `users/{uid}/notifications`
        const qSub = query(collection(db, 'users', user.uid, 'notifications'));
        const unsubSub = onSnapshot(
            qSub,
            (snapshot) => {
                if (!isMounted) return;
                setBySubcollection(snapshot.docs.map((d) => mapDoc(d, 'subcollection')));
            },
            (error) => console.warn('NotificationBell (subcollection) stream handled:', error.message)
        );

        return () => {
            isMounted = false;
            try { unsubUser(); } catch { }
            try { unsubRecipient(); } catch { }
            try { unsubSub(); } catch { }
        };
    }, [user?.uid]);

    // Merge, deduplicate, and sort newest first
    const notifications = useMemo(() => {
        const merged = new Map<string, NotificationItem>();
        [...byUserId, ...byRecipientId, ...bySubcollection].forEach((item) => {
            merged.set(`${item.source}_${item.id}`, item);
        });
        return Array.from(merged.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
    }, [byUserId, byRecipientId, bySubcollection]);

    // Close dropdown on outside click
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const unreadCount = notifications.filter((n) => !n.read).length;

    const getNotificationDocRef = (item: NotificationItem) => {
        if (item.source === 'subcollection' && user?.uid) {
            return doc(db, 'users', user.uid, 'notifications', item.id);
        }
        return doc(db, 'notifications', item.id);
    };

    const handleMarkAsRead = async (item: NotificationItem, e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        try {
            await updateDoc(getNotificationDocRef(item), { read: true, isRead: true });
        } catch (err) {
            console.error('Failed to mark notification read:', err);
        }
    };

    const handleMarkAllAsRead = async () => {
        const unread = notifications.filter((n) => !n.read);
        if (unread.length === 0) return;

        try {
            const batch = writeBatch(db);
            unread.forEach((n) => {
                batch.update(getNotificationDocRef(n), { read: true, isRead: true });
            });
            await batch.commit();
        } catch (err) {
            console.error('Failed to mark all notifications read:', err);
        }
    };

    const handleNotificationClick = (item: NotificationItem) => {
        if (!item.read) handleMarkAsRead(item);
        if (item.link) {
            setIsOpen(false);
            navigate(item.link);
        }
    };

    const getIcon = (type?: string) => {
        switch (type) {
            case 'warning':
                return <AlertTriangle size={16} color="#eab308" />;
            case 'success':
            case 'approval':
                return <CheckCircle2 size={16} color="#22c55e" />;
            case 'alert':
            case 'rejection':
                return <AlertTriangle size={16} color="#ef4444" />;
            default:
                return <Info size={16} color="#3b82f6" />;
        }
    };

    return (
        <div className="nb-wrapper" ref={dropdownRef}>
            <button
                className={`nb-bell-btn ${unreadCount > 0 ? 'nb-bell-btn--unread' : ''}`}
                onClick={() => setIsOpen(!isOpen)}
                title="Notifications"
            >
                <Bell size={18} style={{ color: 'green' }} />
                {unreadCount > 0 && (
                    <span className="nb-badge">
                        {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                )}
            </button>

            {isOpen && (
                <div className="nb-dropdown animate-fade-in">
                    <div className="nb-dropdown-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Bell size={16} color="var(--mlab-blue)" />
                            <strong style={{ fontSize: '0.9rem', color: 'var(--mlab-midnight)' }}>Notifications</strong>
                            {unreadCount > 0 && (
                                <span className="nb-header-count">{unreadCount} new</span>
                            )}
                        </div>
                        {unreadCount > 0 && (
                            <button className="nb-link-btn" onClick={handleMarkAllAsRead}>
                                <Check size={13} /> Mark all read
                            </button>
                        )}
                    </div>

                    <div className="nb-dropdown-body">
                        {notifications.length === 0 ? (
                            <div className="nb-empty">
                                <Bell size={32} style={{ opacity: 0.3 }} />
                                <p>No notifications yet</p>
                            </div>
                        ) : (
                            notifications.map((item) => (
                                <div
                                    key={`${item.source}_${item.id}`}
                                    className={`nb-item ${!item.read ? 'nb-item--unread' : ''}`}
                                    onClick={() => handleNotificationClick(item)}
                                >
                                    <div className="nb-item-icon">
                                        {getIcon(item.type)}
                                    </div>

                                    <div className="nb-item-content">
                                        <div className="nb-item-title">{item.title}</div>
                                        <div className="nb-item-msg">{item.message}</div>
                                        <div className="nb-item-time">
                                            {item.createdAtMs > 0 ? moment(item.createdAtMs).fromNow() : 'Just now'}
                                        </div>
                                    </div>

                                    {!item.read && (
                                        <button
                                            className="nb-read-btn"
                                            onClick={(e) => handleMarkAsRead(item, e)}
                                            title="Mark as read"
                                        >
                                            <div className="nb-unread-dot" />
                                        </button>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};