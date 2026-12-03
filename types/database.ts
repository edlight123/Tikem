export type UserRole = 'attendee' | 'organizer' | 'admin' | 'super_admin'

export type TicketStatus = 'active' | 'used' | 'cancelled'

export type ScanResult = 'valid' | 'already_used' | 'invalid'

export type NotificationType = 
  // Discretionary notifications (see lib/notifications/policy.ts) — these obey
  // quiet hours, per-category opt-outs and once-ever caps.
  | 'event_filling_fast'
  | 'city_discovery'
  // Thursday: this weekend in your city (lib/notifications/weekly-digest).
  | 'weekend_digest'
  | 'organizer_milestone'
  | 'organizer_nudge'
  // About three weeks before an occasion: make your poster (app/api/cron/organizer-season).
  | 'organizer_season'
  // The one 09:00 note on a Haitian holiday (app/api/cron/national-day-push).
  | 'national_day'
  // "Your event got N views yesterday" (lib/notifications/daily-views.ts).
  | 'organizer_daily_views'
  // A connection invited you to an event, or someone joined from your invite
  // link (lib/invites). Discretionary: policy category 'friend_invite'.
  | 'friend_invite'
  | 'invite_joined'
  // 'X started following you' (lib/notifications/new-follower), once per follower.
  | 'new_follower'
  // The morning after an event (lib/postEvent): "how was it?" to checked-in
  // attendees, and the recap to the organizer side. Discretionary.
  | 'event_feedback'
  | 'organizer_recap'
  | 'ticket_purchased' 
  | 'ticket_transfer'
  | 'event_updated' 
  | 'event_reminder_24h' 
  | 'event_reminder_3h' 
  | 'event_reminder_30min'
  | 'event_cancelled'
  | 'verification'
  | 'staff_invite'
  | 'verification_submitted'
  | 'verification_approved'
  | 'verification_rejected'
  | 'verification_info_needed'
  | 'connection_request'
  | 'connection_accepted'
  | 'organizer_message'
  | 'organizer_reply'
  | 'payment_dispute'
  // An organizer's payout account can no longer take money for a LIVE event.
  // Transactional: it is about their own money and is never suppressed.
  | 'payout_account_blocked'
  // A MonCash withdrawal outcome (sent / in review / confirming / failed / paid).
  // Transactional (policy category 'payout'): never suppressed by marketing prefs.
  | 'withdrawal_update'
  // A sign-in method (a phone number) was added to the account. Transactional
  // security notice: never suppressed (lib/auth/otp/notify.ts).
  | 'account_security'
  // Admin-only: an unconfirmed instant withdrawal could not be settled automatically.
  | 'withdrawal_escalated'
  // Admin-only: a user reported an event or organizer (App Store 1.2 moderation queue).
  | 'content_reported'
  // Approval lists (docs/specs/approval-lists-and-plus-ones.md). Transactional:
  // a guest asked to join (to the organizer); the host approved / declined it.
  | 'attend_request'
  | 'attend_request_approved'
  | 'attend_request_declined'
  // Community-shared events (lib/community). Transactional: the member asked
  // by sharing or claiming. community_review is admin-only (new share/claim).
  | 'community_event_published'
  | 'community_claim_decided'
  | 'community_review'
  // Door team service (lib/doorTeam). Transactional: the organizer's own
  // request changed (quoted / declined / confirmed), or a crew member was put
  // on a door. door_team_request is admin-only (a new request or payment).
  | 'door_team_update'
  | 'door_team_crew'
  | 'door_team_request'

export interface Database {
  public: {
    Tables: {
      users: {
        Row: {
          id: string
          full_name: string
          email: string
          phone_number: string | null
          role: UserRole
          is_verified: boolean
          verification_status: 'none' | 'pending' | 'approved' | 'rejected'
          notify_ticket_purchase: boolean
          notify_event_updates: boolean
          notify_reminders: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          full_name: string
          email: string
          phone_number?: string | null
          role?: UserRole
          is_verified?: boolean
          verification_status?: 'none' | 'pending' | 'approved' | 'rejected'
          notify_ticket_purchase?: boolean
          notify_event_updates?: boolean
          notify_reminders?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          full_name?: string
          email?: string
          phone_number?: string | null
          role?: UserRole
          is_verified?: boolean
          verification_status?: 'none' | 'pending' | 'approved' | 'rejected'
          notify_ticket_purchase?: boolean
          notify_event_updates?: boolean
          notify_reminders?: boolean
          created_at?: string
          updated_at?: string
        }
      }
      verification_requests: {
        Row: {
          id: string
          user_id: string
          id_front_url: string
          id_back_url: string
          face_photo_url: string
          status: 'pending' | 'approved' | 'rejected'
          reviewed_by: string | null
          reviewed_at: string | null
          rejection_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          id_front_url: string
          id_back_url: string
          face_photo_url: string
          status?: 'pending' | 'approved' | 'rejected'
          reviewed_by?: string | null
          reviewed_at?: string | null
          rejection_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          id_front_url?: string
          id_back_url?: string
          face_photo_url?: string
          status?: 'pending' | 'approved' | 'rejected'
          reviewed_by?: string | null
          reviewed_at?: string | null
          rejection_reason?: string | null
          created_at?: string
          updated_at?: string
        }
      }
      events: {
        Row: {
          id: string
          organizer_id: string
          title: string
          description: string
          category: string
          venue_name: string
          country: string
          city: string
          commune: string
          address: string
          start_datetime: string
          end_datetime: string
          banner_image_url: string | null
          ticket_price: number
          currency: string
          total_tickets: number
          tickets_sold: number
          is_published: boolean
          tags: string[] | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          organizer_id: string
          title: string
          description: string
          category: string
          venue_name: string
          country: string
          city: string
          commune: string
          address: string
          start_datetime: string
          end_datetime: string
          banner_image_url?: string | null
          ticket_price: number
          currency?: string
          total_tickets: number
          tickets_sold?: number
          is_published?: boolean
          tags?: string[] | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          organizer_id?: string
          title?: string
          description?: string
          category?: string
          venue_name?: string
          country?: string
          city?: string
          commune?: string
          address?: string
          start_datetime?: string
          end_datetime?: string
          banner_image_url?: string | null
          ticket_price?: number
          currency?: string
          total_tickets?: number
          tickets_sold?: number
          is_published?: boolean
          tags?: string[] | null
          created_at?: string
          updated_at?: string
        }
      }
      tickets: {
        Row: {
          id: string
          event_id: string
          attendee_id: string
          qr_code_data: string
          status: TicketStatus
          price_paid: number
          purchased_at: string
        }
        Insert: {
          id?: string
          event_id: string
          attendee_id: string
          qr_code_data: string
          status?: TicketStatus
          price_paid: number
          purchased_at?: string
        }
        Update: {
          id?: string
          event_id?: string
          attendee_id?: string
          qr_code_data?: string
          status?: TicketStatus
          price_paid?: number
          purchased_at?: string
        }
      }
      ticket_scans: {
        Row: {
          id: string
          ticket_id: string
          event_id: string
          scanned_by: string
          scanned_at: string
          result: ScanResult
        }
        Insert: {
          id?: string
          ticket_id: string
          event_id: string
          scanned_by: string
          scanned_at?: string
          result: ScanResult
        }
        Update: {
          id?: string
          ticket_id?: string
          event_id?: string
          scanned_by?: string
          scanned_at?: string
          result?: ScanResult
        }
      }
      event_favorites: {
        Row: {
          id: string
          user_id: string
          event_id: string
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          event_id: string
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          event_id?: string
          created_at?: string
        }
      }
      organizer_follows: {
        Row: {
          id: string
          follower_id: string
          organizer_id: string
          created_at: string
        }
        Insert: {
          id?: string
          follower_id: string
          organizer_id: string
          created_at?: string
        }
        Update: {
          id?: string
          follower_id?: string
          organizer_id?: string
          created_at?: string
        }
      }
      event_reviews: {
        Row: {
          id: string
          event_id: string
          user_id: string
          rating: number
          review_text: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          event_id: string
          user_id: string
          rating: number
          review_text?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          event_id?: string
          user_id?: string
          rating?: number
          review_text?: string | null
          created_at?: string
          updated_at?: string
        }
      }
      event_photos: {
        Row: {
          id: string
          event_id: string
          uploaded_by: string
          photo_url: string
          caption: string | null
          created_at: string
        }
        Insert: {
          id?: string
          event_id: string
          uploaded_by: string
          photo_url: string
          caption?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          event_id?: string
          uploaded_by?: string
          photo_url?: string
          caption?: string | null
          created_at?: string
        }
      }
      ticket_transfers: {
        Row: {
          id: string
          ticket_id: string
          from_user_id: string
          to_user_id: string
          transferred_at: string
          transfer_reason: string | null
          ip_address: string | null
        }
        Insert: {
          id?: string
          ticket_id: string
          from_user_id: string
          to_user_id: string
          transferred_at?: string
          transfer_reason?: string | null
          ip_address?: string | null
        }
        Update: {
          id?: string
          ticket_id?: string
          from_user_id?: string
          to_user_id?: string
          transferred_at?: string
          transfer_reason?: string | null
          ip_address?: string | null
        }
      }
      purchase_attempts: {
        Row: {
          id: string
          user_id: string | null
          event_id: string
          ip_address: string
          attempted_at: string
          success: boolean
          quantity: number
          fingerprint: string | null
        }
        Insert: {
          id?: string
          user_id?: string | null
          event_id: string
          ip_address: string
          attempted_at?: string
          success?: boolean
          quantity: number
          fingerprint?: string | null
        }
        Update: {
          id?: string
          user_id?: string | null
          event_id?: string
          ip_address?: string
          attempted_at?: string
          success?: boolean
          quantity?: number
          fingerprint?: string | null
        }
      }
      security_blacklist: {
        Row: {
          id: string
          type: 'user' | 'ip' | 'email'
          value: string
          reason: string
          blacklisted_by: string | null
          blacklisted_at: string
          expires_at: string | null
          notes: string | null
        }
        Insert: {
          id?: string
          type: 'user' | 'ip' | 'email'
          value: string
          reason: string
          blacklisted_by?: string | null
          blacklisted_at?: string
          expires_at?: string | null
          notes?: string | null
        }
        Update: {
          id?: string
          type?: 'user' | 'ip' | 'email'
          value?: string
          reason?: string
          blacklisted_by?: string | null
          blacklisted_at?: string
          expires_at?: string | null
          notes?: string | null
        }
      }
      suspicious_activities: {
        Row: {
          id: string
          user_id: string | null
          activity_type: 'rapid_purchases' | 'duplicate_tickets' | 'unusual_location' | 'bot_behavior' | 'chargeback' | 'multiple_accounts'
          description: string
          severity: 'low' | 'medium' | 'high' | 'critical'
          ip_address: string | null
          metadata: string | null
          detected_at: string
          reviewed: boolean
          reviewed_by: string | null
          reviewed_at: string | null
          action_taken: string | null
        }
        Insert: {
          id?: string
          user_id?: string | null
          activity_type: 'rapid_purchases' | 'duplicate_tickets' | 'unusual_location' | 'bot_behavior' | 'chargeback' | 'multiple_accounts'
          description: string
          severity: 'low' | 'medium' | 'high' | 'critical'
          ip_address?: string | null
          metadata?: string | null
          detected_at?: string
          reviewed?: boolean
          reviewed_by?: string | null
          reviewed_at?: string | null
          action_taken?: string | null
        }
        Update: {
          id?: string
          user_id?: string | null
          activity_type?: 'rapid_purchases' | 'duplicate_tickets' | 'unusual_location' | 'bot_behavior' | 'chargeback' | 'multiple_accounts'
          description?: string
          severity?: 'low' | 'medium' | 'high' | 'critical'
          ip_address?: string | null
          metadata?: string | null
          detected_at?: string
          reviewed?: boolean
          reviewed_by?: string | null
          reviewed_at?: string | null
          action_taken?: string | null
        }
      }
      ticket_tiers: {
        Row: {
          id: string
          event_id: string
          name: string
          description: string | null
          price: number
          total_quantity: number
          sold_quantity: number
          sort_order: number
          is_active: boolean
          sales_start: string | null
          sales_end: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          event_id: string
          name: string
          description?: string | null
          price: number
          total_quantity: number
          sold_quantity?: number
          sort_order?: number
          is_active?: boolean
          sales_start?: string | null
          sales_end?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          event_id?: string
          name?: string
          description?: string | null
          price?: number
          total_quantity?: number
          sold_quantity?: number
          sort_order?: number
          is_active?: boolean
          sales_start?: string | null
          sales_end?: string | null
          created_at?: string
          updated_at?: string
        }
      }
    }
  }
}
