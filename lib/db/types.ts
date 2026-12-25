/**
 * GENERATED FILE — do not edit by hand.
 *
 * Run `npm run db:types` after changing anything in supabase/migrations/.
 * CI fails if this file is out of date with the migrations.
 *
 * Generated from 56 tables by scripts/gen-types.ts.
 */

export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type Database = {
  public: {
    Tables: {
      autopilot_dispatches: {
        Row: {
          attempt_id: string;
          user_id: string;
          mailbox_key: string;
          dispatched_at: string;
          finished_at: string | null;
          counted: boolean;
        };
        Insert: {
          attempt_id: string;
          user_id: string;
          mailbox_key: string;
          dispatched_at: string;
          finished_at?: string | null;
          counted?: boolean;
        };
        Update: {
          attempt_id?: string;
          user_id?: string;
          mailbox_key?: string;
          dispatched_at?: string;
          finished_at?: string | null;
          counted?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'autopilot_dispatches_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      autopilot_events: {
        Row: {
          id: string;
          session_id: string;
          user_id: string;
          send_id: string | null;
          kind: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          user_id: string;
          send_id?: string | null;
          kind: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          user_id?: string;
          send_id?: string | null;
          kind?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'autopilot_events_send_id_fkey';
            columns: ['send_id'];
            isOneToOne: false;
            referencedRelation: 'autopilot_sends';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'autopilot_events_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'autopilot_events_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      autopilot_sends: {
        Row: {
          id: string;
          session_id: string;
          user_id: string;
          kind: string;
          state: string;
          reason: string | null;
          due_at: string | null;
          send_now_version: number | null;
          limit_deferred: boolean;
          subject: string | null;
          body: string | null;
          to_email: string | null;
          to_hash: string | null;
          source_key: string | null;
          edited_at: string | null;
          approved_at: string | null;
          batch_review_required: boolean;
          counted_approval: boolean;
          rep_hold: boolean;
          cleared: string[];
          no_reply_confirmed_at: string | null;
          version: number;
          idempotency_key: string;
          provider_message_id: string | null;
          sending_at: string | null;
          attempt_id: string | null;
          dispatched_at: string | null;
          sending_connection_id: string | null;
          sent_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          user_id: string;
          kind: string;
          state: string;
          reason?: string | null;
          due_at?: string | null;
          send_now_version?: number | null;
          limit_deferred?: boolean;
          subject?: string | null;
          body?: string | null;
          to_email?: string | null;
          to_hash?: string | null;
          source_key?: string | null;
          edited_at?: string | null;
          approved_at?: string | null;
          batch_review_required?: boolean;
          counted_approval?: boolean;
          rep_hold?: boolean;
          cleared?: string[];
          no_reply_confirmed_at?: string | null;
          version?: number;
          idempotency_key?: string;
          provider_message_id?: string | null;
          sending_at?: string | null;
          attempt_id?: string | null;
          dispatched_at?: string | null;
          sending_connection_id?: string | null;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          user_id?: string;
          kind?: string;
          state?: string;
          reason?: string | null;
          due_at?: string | null;
          send_now_version?: number | null;
          limit_deferred?: boolean;
          subject?: string | null;
          body?: string | null;
          to_email?: string | null;
          to_hash?: string | null;
          source_key?: string | null;
          edited_at?: string | null;
          approved_at?: string | null;
          batch_review_required?: boolean;
          counted_approval?: boolean;
          rep_hold?: boolean;
          cleared?: string[];
          no_reply_confirmed_at?: string | null;
          version?: number;
          idempotency_key?: string;
          provider_message_id?: string | null;
          sending_at?: string | null;
          attempt_id?: string | null;
          dispatched_at?: string | null;
          sending_connection_id?: string | null;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'autopilot_sends_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'autopilot_sends_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      autopilot_settings: {
        Row: {
          user_id: string;
          enabled: boolean;
          enabled_at: string | null;
          send_minute: number;
          approved_count: number;
          paused_at: string | null;
          bounce_paused: boolean;
          bounce_epoch: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          enabled?: boolean;
          enabled_at?: string | null;
          send_minute?: number;
          approved_count?: number;
          paused_at?: string | null;
          bounce_paused?: boolean;
          bounce_epoch?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          enabled?: boolean;
          enabled_at?: string | null;
          send_minute?: number;
          approved_count?: number;
          paused_at?: string | null;
          bounce_paused?: boolean;
          bounce_epoch?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'autopilot_settings_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      bookings: {
        Row: {
          id: string;
          session_id: string | null;
          provider: string;
          provider_event_id: string;
          prospect_email: string | null;
          prospect_name: string | null;
          starts_at: string | null;
          status: string;
          created_at: string;
          rescheduled_from_uid: string | null;
          legacy_unlinked: boolean;
        };
        Insert: {
          id?: string;
          session_id?: string | null;
          provider?: string;
          provider_event_id: string;
          prospect_email?: string | null;
          prospect_name?: string | null;
          starts_at?: string | null;
          status?: string;
          created_at?: string;
          rescheduled_from_uid?: string | null;
          legacy_unlinked?: boolean;
        };
        Update: {
          id?: string;
          session_id?: string | null;
          provider?: string;
          provider_event_id?: string;
          prospect_email?: string | null;
          prospect_name?: string | null;
          starts_at?: string | null;
          status?: string;
          created_at?: string;
          rescheduled_from_uid?: string | null;
          legacy_unlinked?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'bookings_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      business_profiles: {
        Row: {
          id: string;
          user_id: string;
          company_name: string;
          tagline: string | null;
          logo_url: string | null;
          website: string | null;
          services: string[];
          pricing: Json | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          company_name: string;
          tagline?: string | null;
          logo_url?: string | null;
          website?: string | null;
          services?: string[];
          pricing?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          company_name?: string;
          tagline?: string | null;
          logo_url?: string | null;
          website?: string | null;
          services?: string[];
          pricing?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'business_profiles_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      card_batches: {
        Row: {
          id: string;
          user_id: string;
          label: string | null;
          size: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          label?: string | null;
          size: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          label?: string | null;
          size?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'card_batches_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      card_leads: {
        Row: {
          id: string;
          user_id: string;
          card_id: string;
          name: string;
          email: string;
          phone: string | null;
          company: string | null;
          note: string | null;
          card_unverified: boolean;
          consent_version: string;
          consent_at: string;
          notified_at: string | null;
          created_at: string;
          visitor_token_hash: string | null;
          session_id: string | null;
          source_session_id: string | null;
          copy_failed: boolean;
        };
        Insert: {
          id?: string;
          user_id: string;
          card_id: string;
          name: string;
          email: string;
          phone?: string | null;
          company?: string | null;
          note?: string | null;
          card_unverified?: boolean;
          consent_version: string;
          consent_at?: string;
          notified_at?: string | null;
          created_at?: string;
          visitor_token_hash?: string | null;
          session_id?: string | null;
          source_session_id?: string | null;
          copy_failed?: boolean;
        };
        Update: {
          id?: string;
          user_id?: string;
          card_id?: string;
          name?: string;
          email?: string;
          phone?: string | null;
          company?: string | null;
          note?: string | null;
          card_unverified?: boolean;
          consent_version?: string;
          consent_at?: string;
          notified_at?: string | null;
          created_at?: string;
          visitor_token_hash?: string | null;
          session_id?: string | null;
          source_session_id?: string | null;
          copy_failed?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'card_leads_card_id_fkey';
            columns: ['card_id'];
            isOneToOne: false;
            referencedRelation: 'cards';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'card_leads_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'card_leads_source_session_id_fkey';
            columns: ['source_session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'card_leads_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      card_orders: {
        Row: {
          id: string;
          user_id: string;
          quantity: number;
          status: string;
          note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          quantity: number;
          status?: string;
          note?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          quantity?: number;
          status?: string;
          note?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'card_orders_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      cards: {
        Row: {
          id: string;
          user_id: string;
          batch_id: string | null;
          code: string;
          status: string;
          created_at: string;
          written_at: string | null;
          verified_at: string | null;
          tag_uid: string | null;
          screen_issued_at: string | null;
          prospect_details_removed: boolean;
          lead_page: boolean;
          lead_page_session_id: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          batch_id?: string | null;
          code: string;
          status?: string;
          created_at?: string;
          written_at?: string | null;
          verified_at?: string | null;
          tag_uid?: string | null;
          screen_issued_at?: string | null;
          prospect_details_removed?: boolean;
          lead_page?: boolean;
          lead_page_session_id?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          batch_id?: string | null;
          code?: string;
          status?: string;
          created_at?: string;
          written_at?: string | null;
          verified_at?: string | null;
          tag_uid?: string | null;
          screen_issued_at?: string | null;
          prospect_details_removed?: boolean;
          lead_page?: boolean;
          lead_page_session_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'cards_batch_id_fkey';
            columns: ['batch_id'];
            isOneToOne: false;
            referencedRelation: 'card_batches';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'cards_lead_page_session_id_fkey';
            columns: ['lead_page_session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'cards_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_messages: {
        Row: {
          id: number;
          session_id: string;
          role: string;
          content: string;
          created_at: string;
          source_topics: string[];
        };
        Insert: {
          id?: number;
          session_id: string;
          role: string;
          content: string;
          created_at?: string;
          source_topics?: string[];
        };
        Update: {
          id?: number;
          session_id?: string;
          role?: string;
          content?: string;
          created_at?: string;
          source_topics?: string[];
        };
        Relationships: [
          {
            foreignKeyName: 'chat_messages_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      chat_unanswered: {
        Row: {
          id: number;
          session_id: string;
          user_id: string;
          question: string;
          created_at: string;
          resolved_at: string | null;
          handed_off: boolean;
          saved_answer: string | null;
        };
        Insert: {
          id?: number;
          session_id: string;
          user_id: string;
          question: string;
          created_at?: string;
          resolved_at?: string | null;
          handed_off?: boolean;
          saved_answer?: string | null;
        };
        Update: {
          id?: number;
          session_id?: string;
          user_id?: string;
          question?: string;
          created_at?: string;
          resolved_at?: string | null;
          handed_off?: boolean;
          saved_answer?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'chat_unanswered_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'chat_unanswered_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      crm_connections: {
        Row: {
          user_id: string;
          generation: string;
          provider: string;
          account_id: string;
          token_cipher: string;
          status: string;
          connected_at: string;
          refresh_until: string | null;
          last_staged_at: string | null;
        };
        Insert: {
          user_id: string;
          generation?: string;
          provider?: string;
          account_id: string;
          token_cipher: string;
          status?: string;
          connected_at?: string;
          refresh_until?: string | null;
          last_staged_at?: string | null;
        };
        Update: {
          user_id?: string;
          generation?: string;
          provider?: string;
          account_id?: string;
          token_cipher?: string;
          status?: string;
          connected_at?: string;
          refresh_until?: string | null;
          last_staged_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'crm_connections_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      crm_exported: {
        Row: {
          session_id: string;
        };
        Insert: {
          session_id: string;
        };
        Update: {
          session_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'crm_exported_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      crm_oauth: {
        Row: {
          user_id: string;
          nonce: string;
          expires_at: string;
          consumed: boolean;
        };
        Insert: {
          user_id: string;
          nonce: string;
          expires_at: string;
          consumed?: boolean;
        };
        Update: {
          user_id?: string;
          nonce?: string;
          expires_at?: string;
          consumed?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'crm_oauth_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      crm_sync: {
        Row: {
          session_id: string;
          user_id: string;
          earlier: boolean;
          job_title: string | null;
          next_step: string | null;
          contact_id: string | null;
          contact_attempt: string | null;
          notes: Json;
          settled_version: string | null;
          reason: string | null;
          retry_version: string | null;
          retry_started_at: string | null;
          failures: number;
          sent: boolean;
        };
        Insert: {
          session_id: string;
          user_id: string;
          earlier?: boolean;
          job_title?: string | null;
          next_step?: string | null;
          contact_id?: string | null;
          contact_attempt?: string | null;
          notes?: Json;
          settled_version?: string | null;
          reason?: string | null;
          retry_version?: string | null;
          retry_started_at?: string | null;
          failures?: number;
          sent?: boolean;
        };
        Update: {
          session_id?: string;
          user_id?: string;
          earlier?: boolean;
          job_title?: string | null;
          next_step?: string | null;
          contact_id?: string | null;
          contact_attempt?: string | null;
          notes?: Json;
          settled_version?: string | null;
          reason?: string | null;
          retry_version?: string | null;
          retry_started_at?: string | null;
          failures?: number;
          sent?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'crm_sync_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'crm_sync_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'crm_connections';
            referencedColumns: ['user_id'];
          },
        ];
      };
      deleted_session_markers: {
        Row: {
          session_id: string;
          user_id: string;
          deleted_at: string;
        };
        Insert: {
          session_id: string;
          user_id: string;
          deleted_at?: string;
        };
        Update: {
          session_id?: string;
          user_id?: string;
          deleted_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'deleted_session_markers_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      do_not_contact: {
        Row: {
          user_id: string;
          address_hash: string;
          reason: string;
          created_at: string;
          bounce_epoch: number | null;
        };
        Insert: {
          user_id: string;
          address_hash: string;
          reason: string;
          created_at?: string;
          bounce_epoch?: number | null;
        };
        Update: {
          user_id?: string;
          address_hash?: string;
          reason?: string;
          created_at?: string;
          bounce_epoch?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'do_not_contact_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      early_access_requests: {
        Row: {
          id: string;
          name: string;
          email: string;
          role: string | null;
          next_event: string | null;
          ref: string | null;
          created_at: string;
          updated_at: string;
          approved_at: string | null;
          approved_by: string | null;
        };
        Insert: {
          id?: string;
          name: string;
          email: string;
          role?: string | null;
          next_event?: string | null;
          ref?: string | null;
          created_at?: string;
          updated_at?: string;
          approved_at?: string | null;
          approved_by?: string | null;
        };
        Update: {
          id?: string;
          name?: string;
          email?: string;
          role?: string | null;
          next_event?: string | null;
          ref?: string | null;
          created_at?: string;
          updated_at?: string;
          approved_at?: string | null;
          approved_by?: string | null;
        };
        Relationships: [];
      };
      email_finder_budget: {
        Row: {
          user_id: string;
          day: string;
          calls: number;
        };
        Insert: {
          user_id: string;
          day: string;
          calls: number;
        };
        Update: {
          user_id?: string;
          day?: string;
          calls?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'email_finder_budget_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      email_finder_suppressions: {
        Row: {
          user_id: string;
          identity_hash: string;
        };
        Insert: {
          user_id: string;
          identity_hash: string;
        };
        Update: {
          user_id?: string;
          identity_hash?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'email_finder_suppressions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      erased_booking_uids: {
        Row: {
          uid_hash: string;
        };
        Insert: {
          uid_hash: string;
        };
        Update: {
          uid_hash?: string;
        };
        Relationships: [];
      };
      event_digests: {
        Row: {
          event_id: string;
          round: number;
          queued_at: string;
        };
        Insert: {
          event_id: string;
          round: number;
          queued_at?: string;
        };
        Update: {
          event_id?: string;
          round?: number;
          queued_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'event_digests_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
        ];
      };
      events: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          event_date: string | null;
          location: string | null;
          niches: Json;
          next_card_sequence: number;
          created_at: string;
          target_cards: number | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          event_date?: string | null;
          location?: string | null;
          niches?: Json;
          next_card_sequence?: number;
          created_at?: string;
          target_cards?: number | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          event_date?: string | null;
          location?: string | null;
          niches?: Json;
          next_card_sequence?: number;
          created_at?: string;
          target_cards?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'events_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      followup_draft_versions: {
        Row: {
          id: string;
          draft_id: string;
          session_id: string;
          channel: string;
          origin: string;
          body: string;
          subject: string | null;
          gate_status: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          draft_id: string;
          session_id: string;
          channel: string;
          origin: string;
          body: string;
          subject?: string | null;
          gate_status: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          draft_id?: string;
          session_id?: string;
          channel?: string;
          origin?: string;
          body?: string;
          subject?: string | null;
          gate_status?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'followup_draft_versions_draft_id_fkey';
            columns: ['draft_id'];
            isOneToOne: false;
            referencedRelation: 'followup_drafts';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'followup_draft_versions_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      followup_drafts: {
        Row: {
          id: string;
          session_id: string;
          channel: string;
          draft_text: string;
          sent_at: string | null;
          generated_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          channel: string;
          draft_text: string;
          sent_at?: string | null;
          generated_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          channel?: string;
          draft_text?: string;
          sent_at?: string | null;
          generated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'followup_drafts_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      followup_events: {
        Row: {
          id: string;
          session_id: string;
          kind: string;
          draft_version_id: string | null;
          channel: string | null;
          backfilled: boolean;
          handoff_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          kind: string;
          draft_version_id?: string | null;
          channel?: string | null;
          backfilled?: boolean;
          handoff_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          kind?: string;
          draft_version_id?: string | null;
          channel?: string | null;
          backfilled?: boolean;
          handoff_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'followup_events_draft_version_id_fkey';
            columns: ['draft_version_id'];
            isOneToOne: false;
            referencedRelation: 'followup_draft_versions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'followup_events_handoff_id_fkey';
            columns: ['handoff_id'];
            isOneToOne: true;
            referencedRelation: 'followup_events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'followup_events_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      followup_reminders: {
        Row: {
          id: string;
          session_id: string;
          user_id: string;
          draft_version_id: string;
          channel: string;
          due_at: string;
          timezone: string;
          status: string;
          ended_reason: string | null;
          created_at: string;
          ended_at: string | null;
        };
        Insert: {
          id?: string;
          session_id: string;
          user_id: string;
          draft_version_id: string;
          channel: string;
          due_at: string;
          timezone: string;
          status?: string;
          ended_reason?: string | null;
          created_at?: string;
          ended_at?: string | null;
        };
        Update: {
          id?: string;
          session_id?: string;
          user_id?: string;
          draft_version_id?: string;
          channel?: string;
          due_at?: string;
          timezone?: string;
          status?: string;
          ended_reason?: string | null;
          created_at?: string;
          ended_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'followup_reminders_draft_version_id_fkey';
            columns: ['draft_version_id'];
            isOneToOne: false;
            referencedRelation: 'followup_draft_versions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'followup_reminders_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'followup_reminders_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      jobs: {
        Row: {
          id: string;
          type: string;
          session_id: string | null;
          user_id: string;
          payload: Json;
          steps: Json;
          status: string;
          attempts: number;
          max_attempts: number;
          run_after: string;
          locked_at: string | null;
          locked_by: string | null;
          last_error: string | null;
          created_at: string;
          updated_at: string;
          lead_id: string | null;
        };
        Insert: {
          id?: string;
          type: string;
          session_id?: string | null;
          user_id: string;
          payload?: Json;
          steps?: Json;
          status?: string;
          attempts?: number;
          max_attempts?: number;
          run_after?: string;
          locked_at?: string | null;
          locked_by?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          lead_id?: string | null;
        };
        Update: {
          id?: string;
          type?: string;
          session_id?: string | null;
          user_id?: string;
          payload?: Json;
          steps?: Json;
          status?: string;
          attempts?: number;
          max_attempts?: number;
          run_after?: string;
          locked_at?: string | null;
          locked_by?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          lead_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'jobs_lead_id_fkey';
            columns: ['lead_id'];
            isOneToOne: false;
            referencedRelation: 'card_leads';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'jobs_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'jobs_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      joined_lead_captures: {
        Row: {
          source_id: string;
          session_id: string;
          save_id: string;
          captured_at: string;
          event_id: string | null;
          details: Json;
          original_topics: string[] | null;
        };
        Insert: {
          source_id: string;
          session_id: string;
          save_id: string;
          captured_at: string;
          event_id?: string | null;
          details: Json;
          original_topics?: string[] | null;
        };
        Update: {
          source_id?: string;
          session_id?: string;
          save_id?: string;
          captured_at?: string;
          event_id?: string | null;
          details?: Json;
          original_topics?: string[] | null;
        };
        Relationships: [
          {
            foreignKeyName: 'joined_lead_captures_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'joined_lead_captures_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      knowledge_base: {
        Row: {
          id: string;
          user_id: string;
          topic: string;
          content: string;
          source: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          topic: string;
          content: string;
          source?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          topic?: string;
          content?: string;
          source?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'knowledge_base_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      lead_email_finder: {
        Row: {
          session_id: string;
          user_id: string;
          job_id: string | null;
          name_key: string | null;
          domain: string | null;
          status: string;
          email: string | null;
          provider: string | null;
          checked_at: string | null;
          budget_day: string | null;
          requires_profile_confirmation: boolean;
        };
        Insert: {
          session_id: string;
          user_id: string;
          job_id?: string | null;
          name_key?: string | null;
          domain?: string | null;
          status: string;
          email?: string | null;
          provider?: string | null;
          checked_at?: string | null;
          budget_day?: string | null;
          requires_profile_confirmation?: boolean;
        };
        Update: {
          session_id?: string;
          user_id?: string;
          job_id?: string | null;
          name_key?: string | null;
          domain?: string | null;
          status?: string;
          email?: string | null;
          provider?: string | null;
          checked_at?: string | null;
          budget_day?: string | null;
          requires_profile_confirmation?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'lead_email_finder_job_id_fkey';
            columns: ['job_id'];
            isOneToOne: false;
            referencedRelation: 'jobs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'lead_email_finder_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'lead_email_finder_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      lead_profile: {
        Row: {
          id: string;
          session_id: string;
          user_id: string;
          url: string;
          removed_urls: string[];
          status: string;
          profile_name: string | null;
          facts: Json;
          evidence: string | null;
          cost_usd: number;
          fetched_at: string | null;
          created_at: string;
          updated_at: string;
          finder_confirmation: Json | null;
        };
        Insert: {
          id?: string;
          session_id: string;
          user_id: string;
          url: string;
          removed_urls?: string[];
          status?: string;
          profile_name?: string | null;
          facts?: Json;
          evidence?: string | null;
          cost_usd?: number;
          fetched_at?: string | null;
          created_at?: string;
          updated_at?: string;
          finder_confirmation?: Json | null;
        };
        Update: {
          id?: string;
          session_id?: string;
          user_id?: string;
          url?: string;
          removed_urls?: string[];
          status?: string;
          profile_name?: string | null;
          facts?: Json;
          evidence?: string | null;
          cost_usd?: number;
          fetched_at?: string | null;
          created_at?: string;
          updated_at?: string;
          finder_confirmation?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'lead_profile_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'lead_profile_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      mailbox_connections: {
        Row: {
          user_id: string;
          connection_id: string;
          provider: string;
          address: string;
          status: string;
          refresh_token_cipher: string | null;
          access_token_cipher: string | null;
          access_expires_at: string | null;
          sender_checked_at: string | null;
          sender_auth: Json | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          connection_id?: string;
          provider: string;
          address: string;
          status?: string;
          refresh_token_cipher?: string | null;
          access_token_cipher?: string | null;
          access_expires_at?: string | null;
          sender_checked_at?: string | null;
          sender_auth?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          connection_id?: string;
          provider?: string;
          address?: string;
          status?: string;
          refresh_token_cipher?: string | null;
          access_token_cipher?: string | null;
          access_expires_at?: string | null;
          sender_checked_at?: string | null;
          sender_auth?: Json | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'mailbox_connections_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      pitch_ratings: {
        Row: {
          id: number;
          session_id: string;
          user_id: string;
          pitch: string;
          model: string | null;
          prompt: string | null;
          rating: number;
          reason: string | null;
          rated_at: string;
        };
        Insert: {
          id?: number;
          session_id: string;
          user_id: string;
          pitch: string;
          model?: string | null;
          prompt?: string | null;
          rating: number;
          reason?: string | null;
          rated_at?: string;
        };
        Update: {
          id?: number;
          session_id?: string;
          user_id?: string;
          pitch?: string;
          model?: string | null;
          prompt?: string | null;
          rating?: number;
          reason?: string | null;
          rated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'pitch_ratings_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'pitch_ratings_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      playbook_entries: {
        Row: {
          id: string;
          user_id: string;
          problem: string;
          why: string | null;
          checks: string[];
          resource_url: string | null;
          created_at: string;
          updated_at: string;
          headline: string | null;
          price: string | null;
          is_default: boolean;
        };
        Insert: {
          id?: string;
          user_id: string;
          problem: string;
          why?: string | null;
          checks?: string[];
          resource_url?: string | null;
          created_at?: string;
          updated_at?: string;
          headline?: string | null;
          price?: string | null;
          is_default?: boolean;
        };
        Update: {
          id?: string;
          user_id?: string;
          problem?: string;
          why?: string | null;
          checks?: string[];
          resource_url?: string | null;
          created_at?: string;
          updated_at?: string;
          headline?: string | null;
          price?: string | null;
          is_default?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: 'playbook_entries_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          id: string;
          full_name: string;
          title: string | null;
          bio: string | null;
          photo_url: string | null;
          linkedin_url: string | null;
          phone: string | null;
          created_at: string;
          updated_at: string;
          contact_email: string | null;
          booking_url: string | null;
          timezone: string;
          language: string;
          low_stock_at: number;
          pitch_tone: string;
          pitch_hook: string | null;
          pitch_avoid: string | null;
          review_before_live: boolean;
          contact_form: Json | null;
          assistant_blocked_topics: string[];
          weekly_digest: boolean;
          followup_prefs: Json | null;
          pitch_sample: string | null;
          notify_booking_enabled: boolean;
          notify_booking_dispatches: string[];
        };
        Insert: {
          id: string;
          full_name: string;
          title?: string | null;
          bio?: string | null;
          photo_url?: string | null;
          linkedin_url?: string | null;
          phone?: string | null;
          created_at?: string;
          updated_at?: string;
          contact_email?: string | null;
          booking_url?: string | null;
          timezone?: string;
          language?: string;
          low_stock_at?: number;
          pitch_tone?: string;
          pitch_hook?: string | null;
          pitch_avoid?: string | null;
          review_before_live?: boolean;
          contact_form?: Json | null;
          assistant_blocked_topics?: string[];
          weekly_digest?: boolean;
          followup_prefs?: Json | null;
          pitch_sample?: string | null;
          notify_booking_enabled?: boolean;
          notify_booking_dispatches?: string[];
        };
        Update: {
          id?: string;
          full_name?: string;
          title?: string | null;
          bio?: string | null;
          photo_url?: string | null;
          linkedin_url?: string | null;
          phone?: string | null;
          created_at?: string;
          updated_at?: string;
          contact_email?: string | null;
          booking_url?: string | null;
          timezone?: string;
          language?: string;
          low_stock_at?: number;
          pitch_tone?: string;
          pitch_hook?: string | null;
          pitch_avoid?: string | null;
          review_before_live?: boolean;
          contact_form?: Json | null;
          assistant_blocked_topics?: string[];
          weekly_digest?: boolean;
          followup_prefs?: Json | null;
          pitch_sample?: string | null;
          notify_booking_enabled?: boolean;
          notify_booking_dispatches?: string[];
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_id_fkey';
            columns: ['id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      prospect_removals: {
        Row: {
          id: string;
          user_id: string;
          event_id: string | null;
          removed_at: string;
          proof: string;
          status: string;
          session_id: string | null;
          visitor_token_hash: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          event_id?: string | null;
          removed_at?: string;
          proof: string;
          status?: string;
          session_id?: string | null;
          visitor_token_hash?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          event_id?: string | null;
          removed_at?: string;
          proof?: string;
          status?: string;
          session_id?: string | null;
          visitor_token_hash?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'prospect_removals_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'prospect_removals_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'prospect_removals_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      prospect_requests: {
        Row: {
          id: string;
          session_id: string;
          kind: string;
          channel: string;
          contact_value: string;
          best_time: string | null;
          consent_version: string;
          consent_at: string;
          requester_token_hash: string;
          status: string;
          done_at: string | null;
          created_at: string;
          alert_sent_at: string | null;
          crm_request_order: number | null;
        };
        Insert: {
          id?: string;
          session_id: string;
          kind: string;
          channel: string;
          contact_value: string;
          best_time?: string | null;
          consent_version: string;
          consent_at?: string;
          requester_token_hash: string;
          status?: string;
          done_at?: string | null;
          created_at?: string;
          alert_sent_at?: string | null;
          crm_request_order?: number | null;
        };
        Update: {
          id?: string;
          session_id?: string;
          kind?: string;
          channel?: string;
          contact_value?: string;
          best_time?: string | null;
          consent_version?: string;
          consent_at?: string;
          requester_token_hash?: string;
          status?: string;
          done_at?: string | null;
          created_at?: string;
          alert_sent_at?: string | null;
          crm_request_order?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'prospect_requests_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      rep_setup: {
        Row: {
          user_id: string;
          step: number;
          finished_at: string | null;
          practice: string;
          site_url: string | null;
          site_status: string | null;
          site_started_at: string | null;
          site_drafts: Json | null;
          created_at: string;
          updated_at: string;
          agent_hash: string | null;
          agent_until: string | null;
          agent_seed: Json;
          agent_draft: Json;
          agent_writes: number;
          welcome_stage: string | null;
        };
        Insert: {
          user_id: string;
          step?: number;
          finished_at?: string | null;
          practice?: string;
          site_url?: string | null;
          site_status?: string | null;
          site_started_at?: string | null;
          site_drafts?: Json | null;
          created_at?: string;
          updated_at?: string;
          agent_hash?: string | null;
          agent_until?: string | null;
          agent_seed?: Json;
          agent_draft?: Json;
          agent_writes?: number;
          welcome_stage?: string | null;
        };
        Update: {
          user_id?: string;
          step?: number;
          finished_at?: string | null;
          practice?: string;
          site_url?: string | null;
          site_status?: string | null;
          site_started_at?: string | null;
          site_drafts?: Json | null;
          created_at?: string;
          updated_at?: string;
          agent_hash?: string | null;
          agent_until?: string | null;
          agent_seed?: Json;
          agent_draft?: Json;
          agent_writes?: number;
          welcome_stage?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'rep_setup_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      screen_card_codes: {
        Row: {
          code: string;
          user_id: string | null;
          issued_at: string;
        };
        Insert: {
          code: string;
          user_id?: string | null;
          issued_at: string;
        };
        Update: {
          code?: string;
          user_id?: string | null;
          issued_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'screen_card_codes_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      session_events: {
        Row: {
          id: number;
          session_id: string;
          type: string;
          occurred_at: string;
          meta: Json | null;
        };
        Insert: {
          id?: number;
          session_id: string;
          type: string;
          occurred_at?: string;
          meta?: Json | null;
        };
        Update: {
          id?: number;
          session_id?: string;
          type?: string;
          occurred_at?: string;
          meta?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'session_events_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      sessions: {
        Row: {
          id: string;
          user_id: string;
          card_id: string | null;
          event_id: string;
          event_sequence_number: number;
          colour_tag: string;
          prospect_name: string | null;
          prospect_company: string | null;
          prospect_email: string | null;
          prospect_phone: string | null;
          linkedin_url: string | null;
          niche: string | null;
          problems: string[];
          custom_problems: string | null;
          memorable_info: string | null;
          registered_at: string;
          registered_by: string;
          details_completed_at: string | null;
          enrichment_status: string;
          enrichment_attempts: number;
          enrichment_started_at: string | null;
          enrichment_completed_at: string | null;
          enrichment_last_error: string | null;
          research: Json | null;
          generated_pitch: string | null;
          generated_pitch_model: string | null;
          first_viewed_at: string | null;
          view_count: number;
          chat_response_count: number;
          status: string;
          created_at: string;
          updated_at: string;
          details_revision: number;
          rep_pitch: string | null;
          rep_pitch_edited_at: string | null;
          generated_pitch_prompt: string | null;
          first_view_source: string | null;
          prospect_website: string | null;
          pitch_guidance: string | null;
          pitch_approved_at: string | null;
          pitch_approved_revision: number | null;
          followup_sent_at: string | null;
          followup_outcome: string | null;
          last_viewed_at: string | null;
          prospect_picked_problems: string[] | null;
          prospect_submitted_email: string | null;
          prospect_submitted_phone: string | null;
          prospect_consent_at: string | null;
          prospect_answer_token_hash: string | null;
          prospect_form_answers: Json | null;
          prospect_visit_token_hash: string | null;
          erasure_requested_at: string | null;
          preferred_channel: string | null;
          offline_save_id: string | null;
          autopilot_ignored_submission_hash: string | null;
          capture_email_shared_at: string | null;
          capture_email_reviewed: boolean;
          needs_summary: Json | null;
        };
        Insert: {
          id: string;
          user_id: string;
          card_id?: string | null;
          event_id: string;
          event_sequence_number: number;
          colour_tag: string;
          prospect_name?: string | null;
          prospect_company?: string | null;
          prospect_email?: string | null;
          prospect_phone?: string | null;
          linkedin_url?: string | null;
          niche?: string | null;
          problems?: string[];
          custom_problems?: string | null;
          memorable_info?: string | null;
          registered_at?: string;
          registered_by: string;
          details_completed_at?: string | null;
          enrichment_status?: string;
          enrichment_attempts?: number;
          enrichment_started_at?: string | null;
          enrichment_completed_at?: string | null;
          enrichment_last_error?: string | null;
          research?: Json | null;
          generated_pitch?: string | null;
          generated_pitch_model?: string | null;
          first_viewed_at?: string | null;
          view_count?: number;
          chat_response_count?: number;
          status?: string;
          created_at?: string;
          updated_at?: string;
          details_revision?: number;
          rep_pitch?: string | null;
          rep_pitch_edited_at?: string | null;
          generated_pitch_prompt?: string | null;
          first_view_source?: string | null;
          prospect_website?: string | null;
          pitch_guidance?: string | null;
          pitch_approved_at?: string | null;
          pitch_approved_revision?: number | null;
          followup_sent_at?: string | null;
          followup_outcome?: string | null;
          last_viewed_at?: string | null;
          prospect_picked_problems?: string[] | null;
          prospect_submitted_email?: string | null;
          prospect_submitted_phone?: string | null;
          prospect_consent_at?: string | null;
          prospect_answer_token_hash?: string | null;
          prospect_form_answers?: Json | null;
          prospect_visit_token_hash?: string | null;
          erasure_requested_at?: string | null;
          preferred_channel?: string | null;
          offline_save_id?: string | null;
          autopilot_ignored_submission_hash?: string | null;
          capture_email_shared_at?: string | null;
          capture_email_reviewed?: boolean;
          needs_summary?: Json | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          card_id?: string | null;
          event_id?: string;
          event_sequence_number?: number;
          colour_tag?: string;
          prospect_name?: string | null;
          prospect_company?: string | null;
          prospect_email?: string | null;
          prospect_phone?: string | null;
          linkedin_url?: string | null;
          niche?: string | null;
          problems?: string[];
          custom_problems?: string | null;
          memorable_info?: string | null;
          registered_at?: string;
          registered_by?: string;
          details_completed_at?: string | null;
          enrichment_status?: string;
          enrichment_attempts?: number;
          enrichment_started_at?: string | null;
          enrichment_completed_at?: string | null;
          enrichment_last_error?: string | null;
          research?: Json | null;
          generated_pitch?: string | null;
          generated_pitch_model?: string | null;
          first_viewed_at?: string | null;
          view_count?: number;
          chat_response_count?: number;
          status?: string;
          created_at?: string;
          updated_at?: string;
          details_revision?: number;
          rep_pitch?: string | null;
          rep_pitch_edited_at?: string | null;
          generated_pitch_prompt?: string | null;
          first_view_source?: string | null;
          prospect_website?: string | null;
          pitch_guidance?: string | null;
          pitch_approved_at?: string | null;
          pitch_approved_revision?: number | null;
          followup_sent_at?: string | null;
          followup_outcome?: string | null;
          last_viewed_at?: string | null;
          prospect_picked_problems?: string[] | null;
          prospect_submitted_email?: string | null;
          prospect_submitted_phone?: string | null;
          prospect_consent_at?: string | null;
          prospect_answer_token_hash?: string | null;
          prospect_form_answers?: Json | null;
          prospect_visit_token_hash?: string | null;
          erasure_requested_at?: string | null;
          preferred_channel?: string | null;
          offline_save_id?: string | null;
          autopilot_ignored_submission_hash?: string | null;
          capture_email_shared_at?: string | null;
          capture_email_reviewed?: boolean;
          needs_summary?: Json | null;
        };
        Relationships: [
          {
            foreignKeyName: 'sessions_card_id_fkey';
            columns: ['card_id'];
            isOneToOne: false;
            referencedRelation: 'cards';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'sessions_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'sessions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      showcase_items: {
        Row: {
          id: string;
          user_id: string;
          kind: string;
          title: string | null;
          url: string;
          storage_path: string | null;
          takeaway: string | null;
          position: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          kind: string;
          title?: string | null;
          url: string;
          storage_path?: string | null;
          takeaway?: string | null;
          position?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          kind?: string;
          title?: string | null;
          url?: string;
          storage_path?: string | null;
          takeaway?: string | null;
          position?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'showcase_items_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      showcase_quote: {
        Row: {
          user_id: string;
          quote: string;
          name: string | null;
          role: string | null;
          company: string | null;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          quote: string;
          name?: string | null;
          role?: string | null;
          company?: string | null;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          quote?: string;
          name?: string | null;
          role?: string | null;
          company?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'showcase_quote_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      staff_alerts: {
        Row: {
          id: number;
          event: string;
          reason_key: string;
          details: Json;
          count: number;
          first_seen: string;
          last_seen: string;
          resolved_at: string | null;
          resolved_by: string | null;
        };
        Insert: {
          id?: number;
          event: string;
          reason_key?: string;
          details?: Json;
          count?: number;
          first_seen?: string;
          last_seen?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
        };
        Update: {
          id?: number;
          event?: string;
          reason_key?: string;
          details?: Json;
          count?: number;
          first_seen?: string;
          last_seen?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
        };
        Relationships: [];
      };
      staff_audit_log: {
        Row: {
          id: number;
          actor_email: string;
          action: string;
          target_user_id: string | null;
          target_code: string | null;
          meta: Json;
          at: string;
        };
        Insert: {
          id?: number;
          actor_email: string;
          action: string;
          target_user_id?: string | null;
          target_code?: string | null;
          meta?: Json;
          at?: string;
        };
        Update: {
          id?: number;
          actor_email?: string;
          action?: string;
          target_user_id?: string | null;
          target_code?: string | null;
          meta?: Json;
          at?: string;
        };
        Relationships: [];
      };
      team_event_links: {
        Row: {
          event_id: string;
          team_event_id: string;
          user_id: string;
          linked_at: string;
        };
        Insert: {
          event_id: string;
          team_event_id: string;
          user_id: string;
          linked_at?: string;
        };
        Update: {
          event_id?: string;
          team_event_id?: string;
          user_id?: string;
          linked_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'team_event_links_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: true;
            referencedRelation: 'events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_event_links_team_event_id_fkey';
            columns: ['team_event_id'];
            isOneToOne: false;
            referencedRelation: 'team_events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_event_links_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      team_events: {
        Row: {
          id: string;
          team_id: string;
          name: string;
          event_date: string | null;
          location: string | null;
          stand_cost: number | null;
          currency: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          team_id: string;
          name: string;
          event_date?: string | null;
          location?: string | null;
          stand_cost?: number | null;
          currency?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          team_id?: string;
          name?: string;
          event_date?: string | null;
          location?: string | null;
          stand_cost?: number | null;
          currency?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'team_events_team_id_fkey';
            columns: ['team_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id'];
          },
        ];
      };
      team_invites: {
        Row: {
          id: string;
          team_id: string;
          email: string | null;
          role: string;
          token_hash: string;
          invited_by: string;
          created_at: string;
          expires_at: string;
          accepted_at: string | null;
          accepted_by: string | null;
          revoked_at: string | null;
        };
        Insert: {
          id?: string;
          team_id: string;
          email?: string | null;
          role: string;
          token_hash: string;
          invited_by: string;
          created_at?: string;
          expires_at?: string;
          accepted_at?: string | null;
          accepted_by?: string | null;
          revoked_at?: string | null;
        };
        Update: {
          id?: string;
          team_id?: string;
          email?: string | null;
          role?: string;
          token_hash?: string;
          invited_by?: string;
          created_at?: string;
          expires_at?: string;
          accepted_at?: string | null;
          accepted_by?: string | null;
          revoked_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'team_invites_accepted_by_fkey';
            columns: ['accepted_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_invites_invited_by_fkey';
            columns: ['invited_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_invites_team_id_fkey';
            columns: ['team_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id'];
          },
        ];
      };
      team_leads: {
        Row: {
          session_id: string;
          team_event_id: string;
          user_id: string;
          added_at: string;
        };
        Insert: {
          session_id: string;
          team_event_id: string;
          user_id: string;
          added_at?: string;
        };
        Update: {
          session_id?: string;
          team_event_id?: string;
          user_id?: string;
          added_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'team_leads_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'sessions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_leads_team_event_id_fkey';
            columns: ['team_event_id'];
            isOneToOne: false;
            referencedRelation: 'team_events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_leads_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      team_members: {
        Row: {
          team_id: string;
          user_id: string;
          role: string;
          joined_at: string;
          left_at: string | null;
        };
        Insert: {
          team_id: string;
          user_id: string;
          role: string;
          joined_at?: string;
          left_at?: string | null;
        };
        Update: {
          team_id?: string;
          user_id?: string;
          role?: string;
          joined_at?: string;
          left_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'team_members_team_id_fkey';
            columns: ['team_id'];
            isOneToOne: false;
            referencedRelation: 'teams';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_members_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
      team_report_links: {
        Row: {
          id: string;
          team_event_id: string;
          token_hash: string;
          created_by: string;
          topics: string[];
          created_at: string;
          expires_at: string;
          revoked_at: string | null;
        };
        Insert: {
          id?: string;
          team_event_id: string;
          token_hash: string;
          created_by: string;
          topics?: string[];
          created_at?: string;
          expires_at?: string;
          revoked_at?: string | null;
        };
        Update: {
          id?: string;
          team_event_id?: string;
          token_hash?: string;
          created_by?: string;
          topics?: string[];
          created_at?: string;
          expires_at?: string;
          revoked_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'team_report_links_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'team_report_links_team_event_id_fkey';
            columns: ['team_event_id'];
            isOneToOne: false;
            referencedRelation: 'team_events';
            referencedColumns: ['id'];
          },
        ];
      };
      team_switch: {
        Row: {
          only_row: boolean;
          is_on: boolean;
        };
        Insert: {
          only_row?: boolean;
          is_on?: boolean;
        };
        Update: {
          only_row?: boolean;
          is_on?: boolean;
        };
        Relationships: [];
      };
      teams: {
        Row: {
          id: string;
          name: string;
          enabled: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          enabled?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          enabled?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      weekly_digests: {
        Row: {
          user_id: string;
          week_start: string;
          queued_at: string;
        };
        Insert: {
          user_id: string;
          week_start: string;
          queued_at?: string;
        };
        Update: {
          user_id?: string;
          week_start?: string;
          queued_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'weekly_digests_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'users';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: Record<never, never>;
    Functions: {
      team_staff_create: { Args: { p_name: string; p_email: string }; Returns: string };
      team_staff_switch: { Args: { p_team: string; p_on: boolean }; Returns: boolean };
      team_email_allowed: { Args: { p_email: string; p_invited: boolean }; Returns: boolean };
      team_mine: { Args: { p_user: string }; Returns: Json };
      team_invite: {
        Args: { p_actor: string; p_email: string; p_role: string; p_hash: string };
        Returns: string;
      };
      team_invite_cancel: { Args: { p_actor: string; p_invite: string }; Returns: boolean };
      team_invite_preview: { Args: { p_hash: string; p_email: string }; Returns: Json };
      team_join: { Args: { p_user: string; p_hash: string }; Returns: string };
      team_remove: { Args: { p_actor: string; p_user: string }; Returns: boolean };
      team_share_event: {
        Args: { p_user: string; p_event: string; p_earlier: boolean };
        Returns: string;
      };
      team_event_state: { Args: { p_user: string; p_event: string }; Returns: Json };
      team_events_for: { Args: { p_actor: string }; Returns: Json };
      team_report: { Args: { p_actor: string; p_team_event: string }; Returns: Json };
      team_stand_cost: {
        Args: { p_actor: string; p_team_event: string; p_cost: number | null; p_currency: string };
        Returns: undefined;
      };
      team_report_share: {
        Args: { p_actor: string; p_team_event: string; p_hash: string; p_topics: string[] };
        Returns: string;
      };
      team_master: { Args: { p_on: boolean }; Returns: undefined };
      team_purge_invites: { Args: Record<never, never>; Returns: number };
      team_report_unshare: { Args: { p_actor: string; p_team_event: string }; Returns: undefined };
      team_report_open: { Args: { p_hash: string }; Returns: Json };
      save_needs_summary: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_revision: number;
          p_version: string | null;
          p_line: string;
          p_text: string | null;
        };
        Returns: string;
      };
      crm_consume_state: { Args: { p_user_id: string; p_nonce: string }; Returns: boolean };
      crm_connect: {
        Args: { p_user_id: string; p_nonce: string; p_account_id: string; p_cipher: string };
        Returns: boolean;
      };
      crm_disconnect: {
        Args: { p_user_id: string; p_generation: string };
        Returns: Database['public']['Tables']['crm_connections']['Row'] | null;
      };
      crm_stage: { Args: { p_user_id?: string; p_generation?: string }; Returns: number };
      crm_fence: {
        Args: { p_job_id: string; p_worker: string; p_generation: string };
        Returns: Json;
      };
      crm_progress: {
        Args: {
          p_job_id: string;
          p_worker: string;
          p_generation: string;
          p_version: string | null;
          p_change: Json;
        };
        Returns: boolean;
      };
      crm_summary: { Args: { p_user_id: string; p_session_id?: string }; Returns: Json };
      crm_save_details: {
        Args: { p_user_id: string; p_session_id: string; p_title: string; p_next_step: string };
        Returns: boolean;
      };
      crm_retry: { Args: { p_user_id: string; p_session_id: string }; Returns: boolean };
      autopilot_recover_stale: { Args: Record<PropertyKey, never>; Returns: number };
      autopilot_record_signal: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_signal: 'replied' | 'bounced';
          p_kind?: 'first' | 'nudge';
          p_version?: number;
        };
        Returns: boolean;
      };
      autopilot_correct_address: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_kind: string;
          p_version: number;
          p_old: string;
          p_new: string;
        };
        Returns: string;
      };
      autopilot_plan_facts: {
        Args: { p_session_id: string; p_user_id: string; p_kind: string };
        Returns: Json;
      };
      autopilot_rep_action: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_kind: string;
          p_action: string;
          p_version?: number | null;
          p_subject?: string | null;
          p_body?: string | null;
          p_snapshot?: string | null;
        };
        Returns: string;
      };
      autopilot_opt_out: {
        Args: { p_user_id: string; p_address_hash: string; p_address_only?: boolean };
        Returns: boolean;
      };
      setup_link: { Args: { p_user_id: string; p_hash: string; p_seed: Json }; Returns: undefined };
      setup_agent: { Args: { p_hash: string; p_patch: Json }; Returns: Json };
      approve_setup: { Args: { p_user_id: string; p_data: Json }; Returns: undefined };
      save_rep_offers: {
        Args: {
          p_user_id: string;
          p_cards: Json;
          p_default: string | null;
          p_topics: string[] | null;
          p_remove?: string;
        };
        Returns: undefined;
      };
      save_captured_details: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_details: Json;
          p_enqueue: boolean;
          p_expected_revision: number;
          p_save_id: string;
          p_join?: string;
        };
        Returns: Json;
      };
      enqueue_email_finder: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_revision: number;
          p_name: string;
          p_website: string;
          p_name_key: string;
          p_domain: string;
          p_require_profile?: boolean;
        };
        Returns: boolean;
      };
      email_finder_suppressed: {
        Args: { p_user_id: string; p_name_key: string; p_domain: string };
        Returns: boolean;
      };
      reserve_email_finder: {
        Args: { p_session_id: string; p_user_id: string; p_job_id: string; p_attempt: number };
        Returns: string | null;
      };
      finish_email_finder: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_job_id: string;
          p_attempt: number;
          p_email: string | null;
          p_checked_at: string | null;
        };
        Returns: boolean;
      };
      review_found_email: {
        Args: { p_session_id: string; p_user_id: string; p_job_id: string; p_use: boolean };
        Returns: boolean;
      };
      create_rep_lead: {
        Args: { p_session_id: string; p_rep_id: string; p_captured_at?: string };
        Returns: string;
      };
      ensure_lead_page: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: string | null;
      };
      lead_followup_offer: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Json;
      };
      connect_lead_card: {
        Args: { p_session_id: string; p_user_id: string; p_code: string };
        Returns: string;
      };
      issue_screen_card: {
        Args: { p_user_id: string; p_code: string };
        Returns: { code: string; screen_issued_at: string }[];
      };
      ops_card_stock: {
        Args: Record<string, never>;
        Returns: {
          user_id: string;
          in_stock: number;
          handed_out: number;
          lost: number;
          needs_writing: number;
          needs_verifying: number;
          screen_issued: number;
        }[];
      };
      register_card: {
        Args: {
          p_session_id: string;
          p_code: string;
          p_event_id: string;
          p_user_id: string;
          p_registered_by: string;
          p_first_name?: string | null;
        };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      save_card_lead: {
        Args: {
          p_card_id: string;
          p_expected_owner: string;
          p_name: string;
          p_email: string;
          p_phone: string | null;
          p_company: string | null;
          p_note: string | null;
          p_card_unverified: boolean;
          p_consent_version: string;
          p_notify: boolean;
          p_visitor_token_hash?: string | null;
        };
        Returns: boolean;
      };
      save_reviewed_session_details: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_details: Json;
          p_enqueue: boolean;
          p_expected_revision?: number;
          p_offline_save_id?: string;
          p_online_edit?: boolean;
        };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      save_session_details: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_details: Json;
        } & (
          | {
              p_enqueue?: boolean;
              p_expected_revision?: never;
              p_offline_save_id?: never;
              p_online_edit?: never;
            }
          | {
              p_enqueue: boolean;
              p_expected_revision: number;
              p_offline_save_id: string;
              p_online_edit?: boolean;
            }
        );
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      queue_no_tap_followups: {
        Args: { p_now?: string };
        Returns: number;
      };
      queue_request_alerts: {
        Args: { p_now?: string };
        Returns: number;
      };
      save_followup_draft: {
        Args: { p_session_id: string; p_channel: string; p_text: string };
        Returns: boolean;
      };
      count_booked_sessions: {
        Args: { p_session_ids: string[] };
        Returns: number;
      };
      mark_session_booked: {
        Args: { p_session_id: string; p_user_id: string; p_starts_at?: string };
        Returns: string;
      };
      unmark_session_booked: {
        Args: { p_session_id: string; p_user_id: string; p_booking_id: string };
        Returns: boolean;
      };
      mark_followup_sent: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      mark_met_in_person: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      followup_save_version: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_channel: string;
          p_origin: string;
          p_body: string;
          p_subject: string;
          p_gate_status: string;
        };
        Returns: string | null;
      };
      followup_record: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_kind: string;
          p_version_id: string | null;
          p_handoff_id?: string | null;
        };
        Returns: string | null;
      };
      followup_handoff_open: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: string | null;
      };
      followup_record_handoff: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_version_id: string;
          p_ask_id: string | null;
          p_ask_channel: string | null;
          p_ask_contact: string | null;
        };
        Returns: string | null;
      };
      followup_set_reminder: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_version_id: string;
          p_due_at: string;
          p_timezone: string;
        };
        Returns: string | null;
      };
      followup_cancel_reminder: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      finish_card_copy: {
        Args: {
          p_code: string;
          p_user_id: string;
          p_id: string | null;
          p_email: string;
          p_sent: boolean;
        };
        Returns: boolean;
      };
      save_page_contact: {
        Args: {
          p_code: string;
          p_user_id: string;
          p_session_id: string | null;
          p_answer_token_hash: string;
          p_visit_token_hash: string | null;
          p_requester_token_hash: string | null;
          p_screen: boolean;
          p_contact_value: string;
          p_consent_version: string;
          p_notify: boolean;
          p_kind: string | null;
          p_channel: string;
          p_best_time: string | null;
          p_separate: Json;
        };
        Returns: {
          status: string;
          id?: string | null;
          consent_at?: string;
          kind?: string;
          channel?: string;
          best_time?: string | null;
        };
      };
      prospect_contact_claim: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string | null;
          p_visit_token_hash: string | null;
          p_request_token_hash: string | null;
          p_screen: boolean;
        };
        Returns: string;
      };
      save_prospect_contact: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string | null;
          p_visit_token_hash: string | null;
          p_request_token_hash: string | null;
          p_screen: boolean;
          p_email: string | null;
          p_phone: string | null;
          p_answers: Json;
          p_consent_version: string;
          p_source: string;
          p_details_revision: number | null;
        };
        Returns: string;
      };
      add_prospect_answers: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_answer_token_hash: string;
          p_screen: boolean;
          p_answers: Json;
          p_channel: string | null;
        };
        Returns: string;
      };
      set_preferred_channel: {
        Args: { p_session_id: string; p_user_id: string; p_channel: string | null };
        Returns: boolean;
      };
      replace_prospect_request: {
        Args: {
          p_session_id: string;
          p_kind: string;
          p_channel: string;
          p_contact_value: string;
          p_best_time: string | null;
          p_consent_version: string;
          p_requester_token_hash: string;
          p_answer_token_hash: string | null;
        };
        Returns: Database['public']['Tables']['prospect_requests']['Row'];
      };
      withdraw_prospect_request: {
        Args: {
          p_session_id: string;
          p_request_id: string;
          p_requester_token_hash: string | null;
          p_answer_token_hash: string | null;
        };
        Returns: Database['public']['Tables']['prospect_requests']['Row'] | null;
      };
      mark_prospect_request_done: {
        Args: { p_session_id: string; p_request_id: string; p_user_id: string };
        Returns: boolean;
      };
      delete_session: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      prospect_remove_session: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_proof: string;
          p_visitor_token_hash?: string;
        };
        Returns: boolean;
      };
      restore_prospect_removal: {
        Args: { p_removal_id: string; p_user_id: string };
        Returns: boolean;
      };
      purge_backlog_exists: {
        Args: { p_months: number; p_now?: string };
        Returns: boolean;
      };
      purge_expired_sessions: {
        Args: { p_months: number; p_now?: string; p_limit?: number };
        Returns: number | null;
      };
      pick_event: {
        Args: { p_user_id: string };
        Returns: string;
      };
      tap_register_card: {
        Args: { p_session_id: string; p_code: string; p_user_id: string; p_registered_by: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      move_session_to_event: {
        Args: { p_session_id: string; p_event_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      mark_card_lost: {
        Args: { p_code: string; p_user_id: string };
        Returns: undefined;
      };
      record_staff_alert: {
        Args: { p_event: string; p_key: string; p_details: Json };
        Returns: undefined;
      };
      ops_reassign_card: {
        Args: { p_code: string; p_new_user_id: string };
        Returns: undefined;
      };
      release_card: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      queue_event_digests: {
        Args: { p_now?: string };
        Returns: number;
      };
      queue_weekly_digests: {
        Args: { p_now?: string };
        Returns: number;
      };
      confirm_prospect_website: {
        Args: { p_session_id: string; p_user_id: string; p_website: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      void_session: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      record_right_moment: {
        Args: { p_session_id: string; p_type: 'page_returned' | 'booking_opened' };
        Returns: undefined;
      };
      claim_right_moment_alert: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      record_prospect_view: {
        Args: { p_session_id: string; p_source?: 'nfc' | 'qr' };
        Returns: boolean;
      };
      claim_jobs: {
        Args: { p_worker: string; p_limit: number; p_types?: string[] | null };
        Returns: Database['public']['Tables']['jobs']['Row'][];
      };
      save_job_step: {
        Args: { p_job_id: string; p_worker: string; p_step: string; p_output: Json };
        Returns: boolean;
      };
      complete_job: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      yield_job: {
        Args: { p_job_id: string; p_worker: string; p_delay_seconds?: number };
        Returns: boolean;
      };
      restart_job: {
        Args: { p_job_id: string; p_worker: string };
        Returns: boolean;
      };
      fail_job: {
        Args: {
          p_job_id: string;
          p_worker: string;
          p_error: string;
          p_retry_in_seconds: number | null;
        };
        Returns: string | null;
      };
      reap_jobs: {
        Args: { p_stale_after_seconds: number };
        Returns: { job_id: string; job_type: string; outcome: string }[];
      };
      queue_stats: {
        Args: { p_types?: string[] | null };
        Returns: { claimable: number; running: number; stale_queued: number; unhandled: number }[];
      };
      complete_enrichment: {
        Args: {
          p_session_id: string;
          p_research: Json;
          p_pitch: string;
          p_model: string;
          p_revision?: number | null;
          p_prompt?: string | null;
        };
        Returns: string;
      };
      approve_pitch: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_approved: boolean;
          p_seen_revision?: number | null;
          p_seen_status?: string | null;
        };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      enable_review_before_live: {
        Args: { p_user_id: string };
        Returns: number;
      };
      set_rep_pitch: {
        Args: { p_session_id: string; p_user_id: string; p_text: string | null };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      rate_pitch: {
        Args: {
          p_session_id: string;
          p_user_id: string;
          p_rating: number;
          p_reason: string | null;
        };
        Returns: Database['public']['Tables']['pitch_ratings']['Row'];
      };
      claim_chat_response: {
        Args: { p_session_id: string; p_cap?: number };
        Returns: number | null;
      };
      release_chat_response: {
        Args: { p_session_id: string };
        Returns: undefined;
      };
      record_chat_turn: {
        Args: { p_session_id: string; p_question: string; p_answer: string };
        Returns: undefined;
      };
      answer_assistant_question: {
        Args: {
          p_id: number;
          p_user_id: string;
          p_public_question: string;
          p_answer: string;
          p_topic?: string;
        };
        Returns: undefined;
      };
      record_assistant_turn: {
        Args: {
          p_session_id: string;
          p_question: string;
          p_answer: string;
          p_source_topics?: string[];
        };
        Returns: undefined;
      };
      record_chat_unanswered: {
        Args: { p_session_id: string; p_question: string };
        Returns: boolean;
      };
      dismiss_chat_question: {
        Args: { p_id: number; p_user_id: string };
        Returns: boolean;
      };
      answer_chat_question: {
        Args: {
          p_id: number;
          p_user_id: string;
          p_public_question: string;
          p_answer: string;
          p_topic?: string;
        };
        Returns: undefined;
      };
      record_booking: {
        Args: {
          p_uid: string;
          p_status: string;
          p_session_id: string | null;
          p_starts_at: string | null;
          p_email: string | null;
          p_name: string | null;
          p_rescheduled_from: string | null;
          p_host_email?: string;
        };
        Returns: string;
      };
      reject_enrichment: {
        Args: {
          p_session_id: string;
          p_research: Json;
          p_reason: string;
          p_revision?: number | null;
        };
        Returns: string;
      };
      enrichment_snapshot: {
        Args: { p_session_id: string };
        Returns: Json;
      };
      requeue_enrichment: {
        Args: { p_session_id: string; p_user_id: string; p_guidance?: string | null };
        Returns: Database['public']['Tables']['sessions']['Row'];
      };
      enqueue_profile_fetch: {
        Args: { p_session_id: string; p_user_id: string; p_url: string };
        Returns: boolean;
      };
      retry_profile_fetch: {
        Args: { p_session_id: string; p_user_id: string; p_url: string };
        Returns: boolean;
      };
      remove_lead_profile: {
        Args: { p_session_id: string; p_user_id: string };
        Returns: boolean;
      };
      colour_for_sequence: {
        Args: { p_sequence: number };
        Returns: string;
      };
    };
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};

/** Shorthands: `Row<'sessions'>` reads better than the full path at call sites. */
export type Tables = Database['public']['Tables'];
export type Row<T extends keyof Tables> = Tables[T]['Row'];
export type Insert<T extends keyof Tables> = Tables[T]['Insert'];
export type Update<T extends keyof Tables> = Tables[T]['Update'];
