export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      annual_financial_setups: {
        Row: {
          activated_at: string | null
          activated_from_revision: number | null
          activation_key: string | null
          activation_result: Json | null
          active_inputs: Json | null
          active_revision: number | null
          created_at: string
          current_step: number
          draft_inputs: NonNullable<Json>
          draft_version: number
          first_approved_at: string | null
          first_approved_baseline: Json | null
          id: string
          organization_id: string | null
          revision: number
          status: string
          target_year: number
          updated_at: string
          used_activation_keys: string[]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          activated_at?: string | null
          activated_from_revision?: number | null
          activation_key?: string | null
          activation_result?: Json | null
          active_inputs?: Json | null
          active_revision?: number | null
          created_at?: string
          current_step?: number
          draft_inputs?: NonNullable<Json>
          draft_version?: number
          first_approved_at?: string | null
          first_approved_baseline?: Json | null
          id?: string
          organization_id?: string | null
          revision?: number
          status?: string
          target_year: number
          updated_at?: string
          used_activation_keys?: string[]
          user_id?: string
        }
        Update: {
          activated_at?: string | null
          activated_from_revision?: number | null
          activation_key?: string | null
          activation_result?: Json | null
          active_inputs?: Json | null
          active_revision?: number | null
          created_at?: string
          current_step?: number
          draft_inputs?: NonNullable<Json>
          draft_version?: number
          first_approved_at?: string | null
          first_approved_baseline?: Json | null
          id?: string
          organization_id?: string | null
          revision?: number
          status?: string
          target_year?: number
          updated_at?: string
          used_activation_keys?: string[]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "annual_financial_setups_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      companies: {
        Row: {
          advanced_field_visibility: NonNullable<Json>
          apply_business_state_tax: boolean
          archived_at: string | null
          company_type: string
          created_at: string
          current_extra_w4_withholding: number
          default_setaside_method: string
          default_setaside_pct: number | null
          employee_role: string | null
          expected_federal_withholding_per_paycheck: number | null
          id: string
          include_in_tax: boolean
          include_se_tax_in_recommendation: boolean
          k1_tax_treatment: string | null
          merged_into_company_id: string | null
          name: string
          nickname: string
          notes: string
          organization_id: string | null
          pay_frequency: string | null
          projected_annual_gross: number | null
          remaining_paychecks_override: number | null
          source_kind: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          advanced_field_visibility?: NonNullable<Json>
          apply_business_state_tax?: boolean
          archived_at?: string | null
          company_type?: string
          created_at?: string
          current_extra_w4_withholding?: number
          default_setaside_method?: string
          default_setaside_pct?: number | null
          employee_role?: string | null
          expected_federal_withholding_per_paycheck?: number | null
          id?: string
          include_in_tax?: boolean
          include_se_tax_in_recommendation?: boolean
          k1_tax_treatment?: string | null
          merged_into_company_id?: string | null
          name?: string
          nickname?: string
          notes?: string
          organization_id?: string | null
          pay_frequency?: string | null
          projected_annual_gross?: number | null
          remaining_paychecks_override?: number | null
          source_kind?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          advanced_field_visibility?: NonNullable<Json>
          apply_business_state_tax?: boolean
          archived_at?: string | null
          company_type?: string
          created_at?: string
          current_extra_w4_withholding?: number
          default_setaside_method?: string
          default_setaside_pct?: number | null
          employee_role?: string | null
          expected_federal_withholding_per_paycheck?: number | null
          id?: string
          include_in_tax?: boolean
          include_se_tax_in_recommendation?: boolean
          k1_tax_treatment?: string | null
          merged_into_company_id?: string | null
          name?: string
          nickname?: string
          notes?: string
          organization_id?: string | null
          pay_frequency?: string | null
          projected_annual_gross?: number | null
          remaining_paychecks_override?: number | null
          source_kind?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "companies_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      company_closure_periods: {
        Row: {
          closed_on: string
          company_id: string
          created_at: string
          id: string
          organization_id: string | null
          reopened_on: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          closed_on: string
          company_id: string
          created_at?: string
          id?: string
          organization_id?: string | null
          reopened_on?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          closed_on?: string
          company_id?: string
          created_at?: string
          id?: string
          organization_id?: string | null
          reopened_on?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_closure_periods_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_closure_periods_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_access_overrides: {
        Row: {
          access_level: string
          feature_key: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          access_level: string
          feature_key: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          access_level?: string
          feature_key?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      home_office_deductions: {
        Row: {
          allowed_amount: number
          calculated_amount: number
          company_id: string | null
          created_at: string
          deduction_type: string
          id: string
          include_in_tax_calculation: boolean
          method: string
          organization_id: string | null
          prior_year_amount: number | null
          square_feet: number | null
          status: string
          tax_year: number
          unused_capped_amount: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          allowed_amount?: number
          calculated_amount?: number
          company_id?: string | null
          created_at?: string
          deduction_type?: string
          id?: string
          include_in_tax_calculation?: boolean
          method?: string
          organization_id?: string | null
          prior_year_amount?: number | null
          square_feet?: number | null
          status?: string
          tax_year?: number
          unused_capped_amount?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          allowed_amount?: number
          calculated_amount?: number
          company_id?: string | null
          created_at?: string
          deduction_type?: string
          id?: string
          include_in_tax_calculation?: boolean
          method?: string
          organization_id?: string | null
          prior_year_amount?: number | null
          square_feet?: number | null
          status?: string
          tax_year?: number
          unused_capped_amount?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      hsa_contributions: {
        Row: {
          amount: number
          company_id: string | null
          contribution_date: string
          contribution_type: string
          created_at: string
          created_from: string
          id: string
          income_entry_id: string | null
          linked_income_entry_role: string | null
          notes: string | null
          organization_id: string | null
          source_type: string
          tax_year: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          company_id?: string | null
          contribution_date?: string
          contribution_type?: string
          created_at?: string
          created_from?: string
          id?: string
          income_entry_id?: string | null
          linked_income_entry_role?: string | null
          notes?: string | null
          organization_id?: string | null
          source_type?: string
          tax_year?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          company_id?: string | null
          contribution_date?: string
          contribution_type?: string
          created_at?: string
          created_from?: string
          id?: string
          income_entry_id?: string | null
          linked_income_entry_role?: string | null
          notes?: string | null
          organization_id?: string | null
          source_type?: string
          tax_year?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "hsa_contributions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hsa_contributions_income_entry_id_fkey"
            columns: ["income_entry_id"]
            isOneToOne: false
            referencedRelation: "income_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hsa_contributions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      income_entries: {
        Row: {
          additional_tax_reserve: number
          base_tax_estimate: number
          company: string
          cost_basis: number | null
          created_at: string
          deposited_amount: number
          dynamic_tax_recommendation: number
          employer_hsa_contribution: number
          employer_retirement_contribution: number
          entry_kind: string
          federal_withholding: number
          fsa_dependent_care: number
          fsa_health: number
          fsa_limited_purpose: number
          gross_amount: number
          healthcare_deduction: number
          hsa_contribution: number
          id: string
          include_in_cash_flow: boolean
          include_in_tax_estimate: boolean
          income_date: string
          income_type: string
          is_actual: boolean
          linked_employer_hsa_contribution_id: string | null
          linked_hsa_contribution_id: string | null
          linked_transaction_id: string | null
          linked_ytd_catchup_id: string | null
          medicare_withholding: number
          name: string
          needs_review: boolean
          notes: string | null
          organization_id: string | null
          origin_planner_conversion_id: string | null
          origin_type: string
          paycheck_amount: number
          pre_tax_deductions: number
          quarterly_adjustment_amount: number
          realized_gain_loss: number | null
          recommendation_status: string
          retirement_401k: number
          reviewed_at: string | null
          source_bucket: string
          source_id: string | null
          ss_withholding: number
          state_withholding: number
          status: string
          tax_category: string
          taxes_withheld: number
          ui_income_subtype: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          additional_tax_reserve?: number
          base_tax_estimate?: number
          company?: string
          cost_basis?: number | null
          created_at?: string
          deposited_amount?: number
          dynamic_tax_recommendation?: number
          employer_hsa_contribution?: number
          employer_retirement_contribution?: number
          entry_kind?: string
          federal_withholding?: number
          fsa_dependent_care?: number
          fsa_health?: number
          fsa_limited_purpose?: number
          gross_amount?: number
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          include_in_cash_flow?: boolean
          include_in_tax_estimate?: boolean
          income_date?: string
          income_type?: string
          is_actual?: boolean
          linked_employer_hsa_contribution_id?: string | null
          linked_hsa_contribution_id?: string | null
          linked_transaction_id?: string | null
          linked_ytd_catchup_id?: string | null
          medicare_withholding?: number
          name?: string
          needs_review?: boolean
          notes?: string | null
          organization_id?: string | null
          origin_planner_conversion_id?: string | null
          origin_type?: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          quarterly_adjustment_amount?: number
          realized_gain_loss?: number | null
          recommendation_status?: string
          retirement_401k?: number
          reviewed_at?: string | null
          source_bucket?: string
          source_id?: string | null
          ss_withholding?: number
          state_withholding?: number
          status?: string
          tax_category?: string
          taxes_withheld?: number
          ui_income_subtype?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          additional_tax_reserve?: number
          base_tax_estimate?: number
          company?: string
          cost_basis?: number | null
          created_at?: string
          deposited_amount?: number
          dynamic_tax_recommendation?: number
          employer_hsa_contribution?: number
          employer_retirement_contribution?: number
          entry_kind?: string
          federal_withholding?: number
          fsa_dependent_care?: number
          fsa_health?: number
          fsa_limited_purpose?: number
          gross_amount?: number
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          include_in_cash_flow?: boolean
          include_in_tax_estimate?: boolean
          income_date?: string
          income_type?: string
          is_actual?: boolean
          linked_employer_hsa_contribution_id?: string | null
          linked_hsa_contribution_id?: string | null
          linked_transaction_id?: string | null
          linked_ytd_catchup_id?: string | null
          medicare_withholding?: number
          name?: string
          needs_review?: boolean
          notes?: string | null
          organization_id?: string | null
          origin_planner_conversion_id?: string | null
          origin_type?: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          quarterly_adjustment_amount?: number
          realized_gain_loss?: number | null
          recommendation_status?: string
          retirement_401k?: number
          reviewed_at?: string | null
          source_bucket?: string
          source_id?: string | null
          ss_withholding?: number
          state_withholding?: number
          status?: string
          tax_category?: string
          taxes_withheld?: number
          ui_income_subtype?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "income_entries_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "income_entries_origin_planner_conversion_id_fkey"
            columns: ["origin_planner_conversion_id"]
            isOneToOne: false
            referencedRelation: "planner_conversions"
            referencedColumns: ["id"]
          },
        ]
      }
      income_entry_links: {
        Row: {
          allocated_amount: number | null
          allocation_expected_net: number | null
          canonical_entry_id: string
          created_at: string
          created_by_user: boolean
          id: string
          linked_group_id: string
          merged_entry_id: string
          organization_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          allocated_amount?: number | null
          allocation_expected_net?: number | null
          canonical_entry_id: string
          created_at?: string
          created_by_user?: boolean
          id?: string
          linked_group_id: string
          merged_entry_id: string
          organization_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          allocated_amount?: number | null
          allocation_expected_net?: number | null
          canonical_entry_id?: string
          created_at?: string
          created_by_user?: boolean
          id?: string
          linked_group_id?: string
          merged_entry_id?: string
          organization_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      income_forecasts: {
        Row: {
          company_name: string
          company_type: string
          created_at: string
          expected_withholding: number
          gross_income: number
          id: string
          month: string
          notes: string | null
          organization_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_name?: string
          company_type?: string
          created_at?: string
          expected_withholding?: number
          gross_income?: number
          id?: string
          month: string
          notes?: string | null
          organization_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          company_name?: string
          company_type?: string
          created_at?: string
          expected_withholding?: number
          gross_income?: number
          id?: string
          month?: string
          notes?: string | null
          organization_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "income_forecasts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      income_pathway_history: {
        Row: {
          active_income_stream_flags: NonNullable<Json>
          changed_at: string
          changed_by_user: string
          created_at: string
          effective_date: string
          id: string
          new_user_type: string
          organization_id: string | null
          previous_user_type: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active_income_stream_flags?: NonNullable<Json>
          changed_at?: string
          changed_by_user: string
          created_at?: string
          effective_date: string
          id?: string
          new_user_type: string
          organization_id?: string | null
          previous_user_type: string
          user_id: string
        }
        Update: {
          active_income_stream_flags?: NonNullable<Json>
          changed_at?: string
          changed_by_user?: string
          created_at?: string
          effective_date?: string
          id?: string
          new_user_type?: string
          organization_id?: string | null
          previous_user_type?: string
          user_id?: string
        }
        Relationships: []
      }
      investment_income_entries: {
        Row: {
          actual_tax_saved: number | null
          asset_name_or_ticker: string
          cost_basis: number | null
          created_at: string
          entry_date: string
          id: string
          investment_income_type: string
          is_qualified_dividend: boolean
          notes: string
          organization_id: string | null
          sale_proceeds: number | null
          tax_method_used: string | null
          tax_rate_used: number | null
          tax_recommendation: number
          taxable_amount: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          actual_tax_saved?: number | null
          asset_name_or_ticker?: string
          cost_basis?: number | null
          created_at?: string
          entry_date?: string
          id?: string
          investment_income_type: string
          is_qualified_dividend?: boolean
          notes?: string
          organization_id?: string | null
          sale_proceeds?: number | null
          tax_method_used?: string | null
          tax_rate_used?: number | null
          tax_recommendation?: number
          taxable_amount?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          actual_tax_saved?: number | null
          asset_name_or_ticker?: string
          cost_basis?: number | null
          created_at?: string
          entry_date?: string
          id?: string
          investment_income_type?: string
          is_qualified_dividend?: boolean
          notes?: string
          organization_id?: string | null
          sale_proceeds?: number | null
          tax_method_used?: string | null
          tax_rate_used?: number | null
          tax_recommendation?: number
          taxable_amount?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      link_review_dismissals: {
        Row: {
          created_at: string
          id: string
          item_key: string
          note: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          item_key: string
          note?: string | null
          user_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          item_key?: string
          note?: string | null
          user_id?: string
        }
        Relationships: []
      }
      mileage_entries: {
        Row: {
          company_id: string | null
          company_name: string
          created_at: string
          id: string
          miles: number
          month: number
          organization_id: string | null
          updated_at: string
          user_id: string
          year: number
        }
        ComputedFields: never
        Insert: {
          company_id?: string | null
          company_name?: string
          created_at?: string
          id?: string
          miles?: number
          month: number
          organization_id?: string | null
          updated_at?: string
          user_id: string
          year: number
        }
        Update: {
          company_id?: string | null
          company_name?: string
          created_at?: string
          id?: string
          miles?: number
          month?: number
          organization_id?: string | null
          updated_at?: string
          user_id?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "mileage_entries_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mileage_entries_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organization_members: {
        Row: {
          created_at: string
          id: string
          organization_id: string
          role: Database["public"]["Enums"]["app_role"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          organization_id: string
          role?: Database["public"]["Enums"]["app_role"]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          organization_id?: string
          role?: Database["public"]["Enums"]["app_role"]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "organization_members_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          created_at: string
          id: string
          name: string
          owner_user_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name?: string
          owner_user_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          owner_user_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      plaid_accounts: {
        Row: {
          account_business_mode: string
          account_mask: string | null
          account_name: string
          account_routing: string
          account_subtype: string | null
          account_type: string
          available_balance: number | null
          created_at: string
          current_balance: number | null
          default_company_id: string | null
          id: string
          is_active: boolean
          organization_id: string | null
          plaid_account_id: string
          plaid_item_id: string
          sync_enabled: boolean
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_business_mode?: string
          account_mask?: string | null
          account_name?: string
          account_routing?: string
          account_subtype?: string | null
          account_type?: string
          available_balance?: number | null
          created_at?: string
          current_balance?: number | null
          default_company_id?: string | null
          id?: string
          is_active?: boolean
          organization_id?: string | null
          plaid_account_id: string
          plaid_item_id: string
          sync_enabled?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          account_business_mode?: string
          account_mask?: string | null
          account_name?: string
          account_routing?: string
          account_subtype?: string | null
          account_type?: string
          available_balance?: number | null
          created_at?: string
          current_balance?: number | null
          default_company_id?: string | null
          id?: string
          is_active?: boolean
          organization_id?: string | null
          plaid_account_id?: string
          plaid_item_id?: string
          sync_enabled?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "plaid_accounts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "plaid_accounts_plaid_item_id_fkey"
            columns: ["plaid_item_id"]
            isOneToOne: false
            referencedRelation: "plaid_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "plaid_accounts_plaid_item_id_fkey"
            columns: ["plaid_item_id"]
            isOneToOne: false
            referencedRelation: "plaid_items_safe"
            referencedColumns: ["id"]
          },
        ]
      }
      plaid_deleted_tombstones: {
        Row: {
          deleted_at: string
          id: string
          organization_id: string | null
          plaid_transaction_id: string
          reason: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          deleted_at?: string
          id?: string
          organization_id?: string | null
          plaid_transaction_id: string
          reason?: string | null
          user_id: string
        }
        Update: {
          deleted_at?: string
          id?: string
          organization_id?: string | null
          plaid_transaction_id?: string
          reason?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "plaid_deleted_tombstones_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      plaid_items: {
        Row: {
          created_at: string
          cursor: string | null
          id: string
          institution_id: string
          institution_name: string
          item_id: string
          last_successful_sync_at: string | null
          last_sync_attempt_at: string | null
          last_sync_error: string | null
          last_synced_at: string | null
          organization_id: string | null
          status: string
          sync_status: string
          updated_at: string
          user_id: string
          vault_secret_id: string | null
          webhook_url: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          cursor?: string | null
          id?: string
          institution_id?: string
          institution_name?: string
          item_id: string
          last_successful_sync_at?: string | null
          last_sync_attempt_at?: string | null
          last_sync_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          status?: string
          sync_status?: string
          updated_at?: string
          user_id: string
          vault_secret_id?: string | null
          webhook_url?: string | null
        }
        Update: {
          created_at?: string
          cursor?: string | null
          id?: string
          institution_id?: string
          institution_name?: string
          item_id?: string
          last_successful_sync_at?: string | null
          last_sync_attempt_at?: string | null
          last_sync_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          status?: string
          sync_status?: string
          updated_at?: string
          user_id?: string
          vault_secret_id?: string | null
          webhook_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "plaid_items_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      plaid_transactions: {
        Row: {
          amount: number
          authorized_date: string | null
          category_raw: string | null
          created_at: string
          date: string
          dedupe_fingerprint: string | null
          id: string
          imported_at: string
          iso_currency_code: string | null
          merchant_name: string | null
          name: string
          organization_id: string | null
          payment_channel: string | null
          pending: boolean
          plaid_account_id: string
          plaid_transaction_id: string
          raw_json: Json | null
          unofficial_currency_code: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          authorized_date?: string | null
          category_raw?: string | null
          created_at?: string
          date: string
          dedupe_fingerprint?: string | null
          id?: string
          imported_at?: string
          iso_currency_code?: string | null
          merchant_name?: string | null
          name?: string
          organization_id?: string | null
          payment_channel?: string | null
          pending?: boolean
          plaid_account_id: string
          plaid_transaction_id: string
          raw_json?: Json | null
          unofficial_currency_code?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          authorized_date?: string | null
          category_raw?: string | null
          created_at?: string
          date?: string
          dedupe_fingerprint?: string | null
          id?: string
          imported_at?: string
          iso_currency_code?: string | null
          merchant_name?: string | null
          name?: string
          organization_id?: string | null
          payment_channel?: string | null
          pending?: boolean
          plaid_account_id?: string
          plaid_transaction_id?: string
          raw_json?: Json | null
          unofficial_currency_code?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "plaid_transactions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      planner_conversions: {
        Row: {
          bonus_event_id: string | null
          created_at: string
          id: string
          income_entry_id: string | null
          ledger_bucket: string
          needs_review_reason: string | null
          occurrence_date: string
          organization_id: string | null
          status: string
          stream_id: string | null
          transaction_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bonus_event_id?: string | null
          created_at?: string
          id?: string
          income_entry_id?: string | null
          ledger_bucket: string
          needs_review_reason?: string | null
          occurrence_date: string
          organization_id?: string | null
          status?: string
          stream_id?: string | null
          transaction_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          bonus_event_id?: string | null
          created_at?: string
          id?: string
          income_entry_id?: string | null
          ledger_bucket?: string
          needs_review_reason?: string | null
          occurrence_date?: string
          organization_id?: string | null
          status?: string
          stream_id?: string | null
          transaction_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "planner_conversions_bonus_event_id_fkey"
            columns: ["bonus_event_id"]
            isOneToOne: false
            referencedRelation: "projected_bonus_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planner_conversions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planner_conversions_stream_id_fkey"
            columns: ["stream_id"]
            isOneToOne: false
            referencedRelation: "projected_income_streams"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          email: string
          first_name: string
          id: string
          last_name: string
          organization_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email?: string
          first_name?: string
          id?: string
          last_name?: string
          organization_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          email?: string
          first_name?: string
          id?: string
          last_name?: string
          organization_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      projected_bonus_events: {
        Row: {
          amount: number
          created_at: string
          frequency: string
          id: string
          name: string
          organization_id: string | null
          scheduled_date: string
          stream_id: string
          taxes_withheld: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          created_at?: string
          frequency?: string
          id?: string
          name?: string
          organization_id?: string | null
          scheduled_date?: string
          stream_id: string
          taxes_withheld?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          frequency?: string
          id?: string
          name?: string
          organization_id?: string | null
          scheduled_date?: string
          stream_id?: string
          taxes_withheld?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "projected_bonus_events_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projected_bonus_events_stream_id_fkey"
            columns: ["stream_id"]
            isOneToOne: false
            referencedRelation: "projected_income_streams"
            referencedColumns: ["id"]
          },
        ]
      }
      projected_income_overrides: {
        Row: {
          action: string
          additional_tax_reserve: number
          created_at: string
          employer_retirement_contribution: number
          federal_withholding: number
          has_detailed_breakdown: boolean
          healthcare_deduction: number
          hsa_contribution: number
          id: string
          medicare_withholding: number
          new_date: string | null
          notes: string | null
          organization_id: string | null
          override_date: string
          paycheck_amount: number
          pre_tax_deductions: number
          retirement_401k: number
          ss_withholding: number
          state_withholding: number
          stream_id: string
          taxes_withheld: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action?: string
          additional_tax_reserve?: number
          created_at?: string
          employer_retirement_contribution?: number
          federal_withholding?: number
          has_detailed_breakdown?: boolean
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          medicare_withholding?: number
          new_date?: string | null
          notes?: string | null
          organization_id?: string | null
          override_date: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          retirement_401k?: number
          ss_withholding?: number
          state_withholding?: number
          stream_id: string
          taxes_withheld?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          action?: string
          additional_tax_reserve?: number
          created_at?: string
          employer_retirement_contribution?: number
          federal_withholding?: number
          has_detailed_breakdown?: boolean
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          medicare_withholding?: number
          new_date?: string | null
          notes?: string | null
          organization_id?: string | null
          override_date?: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          retirement_401k?: number
          ss_withholding?: number
          state_withholding?: number
          stream_id?: string
          taxes_withheld?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "projected_income_overrides_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projected_income_overrides_stream_id_fkey"
            columns: ["stream_id"]
            isOneToOne: false
            referencedRelation: "projected_income_streams"
            referencedColumns: ["id"]
          },
        ]
      }
      projected_income_streams: {
        Row: {
          additional_tax_reserve: number
          company: string
          company_type: string
          created_at: string
          custom_interval_days: number | null
          employer_retirement_contribution: number
          end_date: string | null
          federal_withholding: number
          forecast_expense_notes: string
          forecast_expense_per_period: number
          healthcare_deduction: number
          hsa_contribution: number
          id: string
          include_in_tax: boolean
          is_active: boolean
          medicare_withholding: number
          notes: string
          organization_id: string | null
          pay_frequency: string
          paycheck_amount: number
          pre_tax_deductions: number
          retirement_401k: number
          source_id: string | null
          ss_withholding: number
          start_date: string
          state_withholding: number
          taxes_withheld: number
          ui_income_subtype: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          additional_tax_reserve?: number
          company?: string
          company_type?: string
          created_at?: string
          custom_interval_days?: number | null
          employer_retirement_contribution?: number
          end_date?: string | null
          federal_withholding?: number
          forecast_expense_notes?: string
          forecast_expense_per_period?: number
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          include_in_tax?: boolean
          is_active?: boolean
          medicare_withholding?: number
          notes?: string
          organization_id?: string | null
          pay_frequency?: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          retirement_401k?: number
          source_id?: string | null
          ss_withholding?: number
          start_date?: string
          state_withholding?: number
          taxes_withheld?: number
          ui_income_subtype?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          additional_tax_reserve?: number
          company?: string
          company_type?: string
          created_at?: string
          custom_interval_days?: number | null
          employer_retirement_contribution?: number
          end_date?: string | null
          federal_withholding?: number
          forecast_expense_notes?: string
          forecast_expense_per_period?: number
          healthcare_deduction?: number
          hsa_contribution?: number
          id?: string
          include_in_tax?: boolean
          is_active?: boolean
          medicare_withholding?: number
          notes?: string
          organization_id?: string | null
          pay_frequency?: string
          paycheck_amount?: number
          pre_tax_deductions?: number
          retirement_401k?: number
          source_id?: string | null
          ss_withholding?: number
          start_date?: string
          state_withholding?: number
          taxes_withheld?: number
          ui_income_subtype?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "projected_income_streams_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      quarter_dashboard_state: {
        Row: {
          created_at: string
          dismissed_at: string | null
          frozen_quarter_target: number | null
          id: string
          organization_id: string | null
          quarter: number
          tax_year: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dismissed_at?: string | null
          frozen_quarter_target?: number | null
          id?: string
          organization_id?: string | null
          quarter: number
          tax_year: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          dismissed_at?: string | null
          frozen_quarter_target?: number | null
          id?: string
          organization_id?: string | null
          quarter?: number
          tax_year?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      retirement_contributions: {
        Row: {
          account_type: string
          apply_to_withholding: boolean
          company_id: string | null
          contribution_amount: number
          contribution_date: string | null
          contribution_type: string
          created_at: string
          employer_match: number
          end_date: string | null
          frequency: string
          id: string
          notes: string | null
          organization_id: string | null
          start_date: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          account_type?: string
          apply_to_withholding?: boolean
          company_id?: string | null
          contribution_amount?: number
          contribution_date?: string | null
          contribution_type?: string
          created_at?: string
          employer_match?: number
          end_date?: string | null
          frequency?: string
          id?: string
          notes?: string | null
          organization_id?: string | null
          start_date?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          account_type?: string
          apply_to_withholding?: boolean
          company_id?: string | null
          contribution_amount?: number
          contribution_date?: string | null
          contribution_type?: string
          created_at?: string
          employer_match?: number
          end_date?: string | null
          frequency?: string
          id?: string
          notes?: string | null
          organization_id?: string | null
          start_date?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "retirement_contributions_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "retirement_contributions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transactions: {
        Row: {
          cost_basis: number
          created_at: string
          estimated_tax: number
          gain_loss: number
          id: string
          notes: string | null
          organization_id: string | null
          sale_date: string
          sale_type: string
          total_sale_amount: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cost_basis?: number
          created_at?: string
          estimated_tax?: number
          gain_loss?: number
          id?: string
          notes?: string | null
          organization_id?: string | null
          sale_date?: string
          sale_type?: string
          total_sale_amount?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          cost_basis?: number
          created_at?: string
          estimated_tax?: number
          gain_loss?: number
          id?: string
          notes?: string | null
          organization_id?: string | null
          sale_date?: string
          sale_type?: string
          total_sale_amount?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_transactions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      student_loans: {
        Row: {
          additional_monthly_payment: number | null
          balance: number
          created_at: string
          current_monthly_payment: number | null
          id: string
          interest_rate: number
          loan_type: string
          months_in_repayment: number | null
          name: string | null
          notes: string | null
          repayment_plan: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          additional_monthly_payment?: number | null
          balance?: number
          created_at?: string
          current_monthly_payment?: number | null
          id?: string
          interest_rate?: number
          loan_type?: string
          months_in_repayment?: number | null
          name?: string | null
          notes?: string | null
          repayment_plan?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          additional_monthly_payment?: number | null
          balance?: number
          created_at?: string
          current_monthly_payment?: number | null
          id?: string
          interest_rate?: number
          loan_type?: string
          months_in_repayment?: number | null
          name?: string | null
          notes?: string | null
          repayment_plan?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      tax_payments: {
        Row: {
          amount: number
          applied_quarter: string
          applied_tax_year: number
          created_at: string
          id: string
          jurisdiction: string
          notes: string | null
          organization_id: string | null
          payment_date: string
          quarter: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          applied_quarter?: string
          applied_tax_year?: number
          created_at?: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          organization_id?: string | null
          payment_date?: string
          quarter?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          applied_quarter?: string
          applied_tax_year?: number
          created_at?: string
          id?: string
          jurisdiction?: string
          notes?: string | null
          organization_id?: string | null
          payment_date?: string
          quarter?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_payments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_savings: {
        Row: {
          amount: number
          created_at: string
          id: string
          notes: string | null
          organization_id: string | null
          savings_date: string
          source: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          created_at?: string
          id?: string
          notes?: string | null
          organization_id?: string | null
          savings_date?: string
          source?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          notes?: string | null
          organization_id?: string | null
          savings_date?: string
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_savings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_settings: {
        Row: {
          auto_convert_future_income_to_ledger: boolean
          business_state_tax_application_mode: string
          business_state_tax_base: string
          business_state_tax_company_ids: string[]
          business_state_tax_enabled: boolean
          business_state_tax_rate: number
          capital_loss_carryforward_long: number
          capital_loss_carryforward_short: number
          capital_loss_carryforward_year: number | null
          created_at: string
          custom_ss_wage_cap_enabled: boolean
          date_of_birth: string | null
          deduction_strategy: string
          deduction_type: string
          enabled_deduction_types: string[]
          enabled_income_sources: NonNullable<Json>
          enabled_personal_income_types: string[]
          filing_status: string
          flat_federal_rate: number | null
          flat_state_rate: number | null
          fund_business_tax_through_payroll: boolean
          household_additional_w2_job_enabled: boolean
          household_business_1099_income_enabled: boolean
          household_investment_income_enabled: boolean
          household_k1_partnership_income_enabled: boolean
          household_other_income_enabled: boolean
          household_rental_income_enabled: boolean
          household_scorp_income_enabled: boolean
          household_spouse_w2_income_enabled: boolean
          household_w2_income_enabled: boolean
          hsa_age55_catchup: boolean
          hsa_coverage_periods: NonNullable<Json>
          hsa_coverage_type: string
          hsa_enabled: boolean
          hsa_source_company_id: string | null
          id: string
          income_profile_type: string
          itemized_deduction_amount: number
          itemized_deductions_enabled: boolean
          itemized_mortgage_balance: number | null
          itemized_mortgage_interest: number
          itemized_other_deductions: number
          last_year_tax: number
          manual_effective_tax_rate: number | null
          onboarding_banner_dismissed: boolean
          onboarding_complete: boolean | null
          onboarding_first_name: string
          onboarding_step: number
          organization_id: string | null
          other_dependents_count: number
          personal_state_tax_annual_estimate: number
          personal_state_tax_mode: string
          personal_state_tax_rate: number
          prior_year_tax_inputs: NonNullable<Json>
          qualifying_children_count: number
          quarterly_tracker_method: string
          salt_cap_override: number | null
          salt_force_sales_tax_election: boolean
          salt_personal_property_tax: number
          salt_property_tax: number
          salt_sales_tax_base: number
          salt_sales_tax_large_purchases: number
          salt_state_income_tax_manual: number
          salt_state_income_tax_mode: string
          ss_wage_cap: number
          standard_deduction_override: number | null
          state_income_tax_enabled: boolean
          state_of_residence: string
          state_tax_enabled: boolean
          student_loan_community_property_override: boolean | null
          student_loan_estimator_enabled: boolean
          student_loan_family_size: number | null
          student_loan_income_override: number | null
          student_loan_interest_annual: number
          student_loan_spouse_income_override: number | null
          subscription_tier: string
          tax_mode: string
          tax_recommendation_method: string
          timezone: string | null
          updated_at: string
          user_id: string
          w2_paycheck_rec_method: string
          withholding_method: string
          withholding_override_amount: number | null
          withholding_override_percent: number | null
          withholding_override_type: string
          ytd_catchup_choice: string | null
        }
        ComputedFields: never
        Insert: {
          auto_convert_future_income_to_ledger?: boolean
          business_state_tax_application_mode?: string
          business_state_tax_base?: string
          business_state_tax_company_ids?: string[]
          business_state_tax_enabled?: boolean
          business_state_tax_rate?: number
          capital_loss_carryforward_long?: number
          capital_loss_carryforward_short?: number
          capital_loss_carryforward_year?: number | null
          created_at?: string
          custom_ss_wage_cap_enabled?: boolean
          date_of_birth?: string | null
          deduction_strategy?: string
          deduction_type?: string
          enabled_deduction_types?: string[]
          enabled_income_sources?: NonNullable<Json>
          enabled_personal_income_types?: string[]
          filing_status?: string
          flat_federal_rate?: number | null
          flat_state_rate?: number | null
          fund_business_tax_through_payroll?: boolean
          household_additional_w2_job_enabled?: boolean
          household_business_1099_income_enabled?: boolean
          household_investment_income_enabled?: boolean
          household_k1_partnership_income_enabled?: boolean
          household_other_income_enabled?: boolean
          household_rental_income_enabled?: boolean
          household_scorp_income_enabled?: boolean
          household_spouse_w2_income_enabled?: boolean
          household_w2_income_enabled?: boolean
          hsa_age55_catchup?: boolean
          hsa_coverage_periods?: NonNullable<Json>
          hsa_coverage_type?: string
          hsa_enabled?: boolean
          hsa_source_company_id?: string | null
          id?: string
          income_profile_type?: string
          itemized_deduction_amount?: number
          itemized_deductions_enabled?: boolean
          itemized_mortgage_balance?: number | null
          itemized_mortgage_interest?: number
          itemized_other_deductions?: number
          last_year_tax?: number
          manual_effective_tax_rate?: number | null
          onboarding_banner_dismissed?: boolean
          onboarding_complete?: boolean | null
          onboarding_first_name?: string
          onboarding_step?: number
          organization_id?: string | null
          other_dependents_count?: number
          personal_state_tax_annual_estimate?: number
          personal_state_tax_mode?: string
          personal_state_tax_rate?: number
          prior_year_tax_inputs?: NonNullable<Json>
          qualifying_children_count?: number
          quarterly_tracker_method?: string
          salt_cap_override?: number | null
          salt_force_sales_tax_election?: boolean
          salt_personal_property_tax?: number
          salt_property_tax?: number
          salt_sales_tax_base?: number
          salt_sales_tax_large_purchases?: number
          salt_state_income_tax_manual?: number
          salt_state_income_tax_mode?: string
          ss_wage_cap?: number
          standard_deduction_override?: number | null
          state_income_tax_enabled?: boolean
          state_of_residence?: string
          state_tax_enabled?: boolean
          student_loan_community_property_override?: boolean | null
          student_loan_estimator_enabled?: boolean
          student_loan_family_size?: number | null
          student_loan_income_override?: number | null
          student_loan_interest_annual?: number
          student_loan_spouse_income_override?: number | null
          subscription_tier?: string
          tax_mode?: string
          tax_recommendation_method?: string
          timezone?: string | null
          updated_at?: string
          user_id: string
          w2_paycheck_rec_method?: string
          withholding_method?: string
          withholding_override_amount?: number | null
          withholding_override_percent?: number | null
          withholding_override_type?: string
          ytd_catchup_choice?: string | null
        }
        Update: {
          auto_convert_future_income_to_ledger?: boolean
          business_state_tax_application_mode?: string
          business_state_tax_base?: string
          business_state_tax_company_ids?: string[]
          business_state_tax_enabled?: boolean
          business_state_tax_rate?: number
          capital_loss_carryforward_long?: number
          capital_loss_carryforward_short?: number
          capital_loss_carryforward_year?: number | null
          created_at?: string
          custom_ss_wage_cap_enabled?: boolean
          date_of_birth?: string | null
          deduction_strategy?: string
          deduction_type?: string
          enabled_deduction_types?: string[]
          enabled_income_sources?: NonNullable<Json>
          enabled_personal_income_types?: string[]
          filing_status?: string
          flat_federal_rate?: number | null
          flat_state_rate?: number | null
          fund_business_tax_through_payroll?: boolean
          household_additional_w2_job_enabled?: boolean
          household_business_1099_income_enabled?: boolean
          household_investment_income_enabled?: boolean
          household_k1_partnership_income_enabled?: boolean
          household_other_income_enabled?: boolean
          household_rental_income_enabled?: boolean
          household_scorp_income_enabled?: boolean
          household_spouse_w2_income_enabled?: boolean
          household_w2_income_enabled?: boolean
          hsa_age55_catchup?: boolean
          hsa_coverage_periods?: NonNullable<Json>
          hsa_coverage_type?: string
          hsa_enabled?: boolean
          hsa_source_company_id?: string | null
          id?: string
          income_profile_type?: string
          itemized_deduction_amount?: number
          itemized_deductions_enabled?: boolean
          itemized_mortgage_balance?: number | null
          itemized_mortgage_interest?: number
          itemized_other_deductions?: number
          last_year_tax?: number
          manual_effective_tax_rate?: number | null
          onboarding_banner_dismissed?: boolean
          onboarding_complete?: boolean | null
          onboarding_first_name?: string
          onboarding_step?: number
          organization_id?: string | null
          other_dependents_count?: number
          personal_state_tax_annual_estimate?: number
          personal_state_tax_mode?: string
          personal_state_tax_rate?: number
          prior_year_tax_inputs?: NonNullable<Json>
          qualifying_children_count?: number
          quarterly_tracker_method?: string
          salt_cap_override?: number | null
          salt_force_sales_tax_election?: boolean
          salt_personal_property_tax?: number
          salt_property_tax?: number
          salt_sales_tax_base?: number
          salt_sales_tax_large_purchases?: number
          salt_state_income_tax_manual?: number
          salt_state_income_tax_mode?: string
          ss_wage_cap?: number
          standard_deduction_override?: number | null
          state_income_tax_enabled?: boolean
          state_of_residence?: string
          state_tax_enabled?: boolean
          student_loan_community_property_override?: boolean | null
          student_loan_estimator_enabled?: boolean
          student_loan_family_size?: number | null
          student_loan_income_override?: number | null
          student_loan_interest_annual?: number
          student_loan_spouse_income_override?: number | null
          subscription_tier?: string
          tax_mode?: string
          tax_recommendation_method?: string
          timezone?: string | null
          updated_at?: string
          user_id?: string
          w2_paycheck_rec_method?: string
          withholding_method?: string
          withholding_override_amount?: number | null
          withholding_override_percent?: number | null
          withholding_override_type?: string
          ytd_catchup_choice?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tax_settings_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_attachments: {
        Row: {
          caption: string | null
          company_id: string | null
          created_at: string
          extracted_amount: number | null
          extracted_date: string | null
          extracted_vendor: string | null
          file_name: string
          file_path: string
          file_size: number | null
          file_type: string | null
          id: string
          ocr_status: string | null
          organization_id: string | null
          thumbnail_path: string | null
          transaction_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          caption?: string | null
          company_id?: string | null
          created_at?: string
          extracted_amount?: number | null
          extracted_date?: string | null
          extracted_vendor?: string | null
          file_name: string
          file_path: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          ocr_status?: string | null
          organization_id?: string | null
          thumbnail_path?: string | null
          transaction_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          caption?: string | null
          company_id?: string | null
          created_at?: string
          extracted_amount?: number | null
          extracted_date?: string | null
          extracted_vendor?: string | null
          file_name?: string
          file_path?: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          ocr_status?: string | null
          organization_id?: string | null
          thumbnail_path?: string | null
          transaction_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_attachments_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_attachments_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_links: {
        Row: {
          confidence_score: number | null
          created_at: string
          created_by_user: boolean
          field_locks: NonNullable<Json>
          id: string
          linked_at: string
          linked_group_id: string
          manual_transaction_id: string | null
          organization_id: string | null
          plaid_transaction_record_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          confidence_score?: number | null
          created_at?: string
          created_by_user?: boolean
          field_locks?: NonNullable<Json>
          id?: string
          linked_at?: string
          linked_group_id: string
          manual_transaction_id?: string | null
          organization_id?: string | null
          plaid_transaction_record_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          confidence_score?: number | null
          created_at?: string
          created_by_user?: boolean
          field_locks?: NonNullable<Json>
          id?: string
          linked_at?: string
          linked_group_id?: string
          manual_transaction_id?: string | null
          organization_id?: string | null
          plaid_transaction_record_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_links_manual_transaction_id_fkey"
            columns: ["manual_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_links_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_links_plaid_transaction_record_id_fkey"
            columns: ["plaid_transaction_record_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_match_group_items: {
        Row: {
          created_at: string
          id: string
          match_group_id: string
          organization_id: string | null
          transaction_id: string
          transaction_source: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          match_group_id: string
          organization_id?: string | null
          transaction_id: string
          transaction_source: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          match_group_id?: string
          organization_id?: string | null
          transaction_id?: string
          transaction_source?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_match_group_items_match_group_id_fkey"
            columns: ["match_group_id"]
            isOneToOne: false
            referencedRelation: "transaction_match_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_match_groups: {
        Row: {
          created_at: string
          difference: number
          id: string
          imported_total: number
          manual_total: number
          note: string | null
          organization_id: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          difference?: number
          id?: string
          imported_total?: number
          manual_total?: number
          note?: string | null
          organization_id?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          difference?: number
          id?: string
          imported_total?: number
          manual_total?: number
          note?: string | null
          organization_id?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      transaction_match_ignores: {
        Row: {
          created_at: string
          id: string
          manual_transaction_id: string | null
          organization_id: string | null
          plaid_transaction_record_id: string | null
          reason: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          manual_transaction_id?: string | null
          organization_id?: string | null
          plaid_transaction_record_id?: string | null
          reason?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          manual_transaction_id?: string | null
          organization_id?: string | null
          plaid_transaction_record_id?: string | null
          reason?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_match_ignores_manual_transaction_id_fkey"
            columns: ["manual_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_match_ignores_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_match_ignores_plaid_transaction_record_id_fkey"
            columns: ["plaid_transaction_record_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      transactions: {
        Row: {
          account_source: string
          actual_withholding: number
          amount: number
          assignment_source: string
          category: string
          company_type: string
          created_at: string
          entity: string
          excluded_from_reports: boolean
          id: string
          is_recurring: boolean
          linked_group_id: string | null
          linked_plaid_account: string | null
          linked_plaid_amount: number | null
          linked_plaid_posted_date: string | null
          linked_plaid_transaction_id: string | null
          match_status: string
          needs_review: boolean
          notes: string | null
          organization_id: string | null
          origin_planner_conversion_id: string | null
          origin_type: string
          origin_ytd_catchup_id: string | null
          parent_transaction_id: string | null
          plaid_transaction_ref: string | null
          receipt_url: string | null
          recommended_withholding: number
          recurring_frequency: string | null
          reviewed_at: string | null
          reviewed_by_user: string | null
          schedule_c_category: string | null
          source_id: string | null
          source_type: string
          status: string
          transaction_date: string
          transaction_type: string
          transfer_subtype: string | null
          updated_at: string
          user_edited: boolean
          user_id: string
          vendor: string
          withholding_saved: boolean
        }
        ComputedFields: never
        Insert: {
          account_source?: string
          actual_withholding?: number
          amount?: number
          assignment_source?: string
          category?: string
          company_type?: string
          created_at?: string
          entity?: string
          excluded_from_reports?: boolean
          id?: string
          is_recurring?: boolean
          linked_group_id?: string | null
          linked_plaid_account?: string | null
          linked_plaid_amount?: number | null
          linked_plaid_posted_date?: string | null
          linked_plaid_transaction_id?: string | null
          match_status?: string
          needs_review?: boolean
          notes?: string | null
          organization_id?: string | null
          origin_planner_conversion_id?: string | null
          origin_type?: string
          origin_ytd_catchup_id?: string | null
          parent_transaction_id?: string | null
          plaid_transaction_ref?: string | null
          receipt_url?: string | null
          recommended_withholding?: number
          recurring_frequency?: string | null
          reviewed_at?: string | null
          reviewed_by_user?: string | null
          schedule_c_category?: string | null
          source_id?: string | null
          source_type?: string
          status?: string
          transaction_date?: string
          transaction_type?: string
          transfer_subtype?: string | null
          updated_at?: string
          user_edited?: boolean
          user_id: string
          vendor?: string
          withholding_saved?: boolean
        }
        Update: {
          account_source?: string
          actual_withholding?: number
          amount?: number
          assignment_source?: string
          category?: string
          company_type?: string
          created_at?: string
          entity?: string
          excluded_from_reports?: boolean
          id?: string
          is_recurring?: boolean
          linked_group_id?: string | null
          linked_plaid_account?: string | null
          linked_plaid_amount?: number | null
          linked_plaid_posted_date?: string | null
          linked_plaid_transaction_id?: string | null
          match_status?: string
          needs_review?: boolean
          notes?: string | null
          organization_id?: string | null
          origin_planner_conversion_id?: string | null
          origin_type?: string
          origin_ytd_catchup_id?: string | null
          parent_transaction_id?: string | null
          plaid_transaction_ref?: string | null
          receipt_url?: string | null
          recommended_withholding?: number
          recurring_frequency?: string | null
          reviewed_at?: string | null
          reviewed_by_user?: string | null
          schedule_c_category?: string | null
          source_id?: string | null
          source_type?: string
          status?: string
          transaction_date?: string
          transaction_type?: string
          transfer_subtype?: string | null
          updated_at?: string
          user_edited?: boolean
          user_id?: string
          vendor?: string
          withholding_saved?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "transactions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_origin_planner_conversion_id_fkey"
            columns: ["origin_planner_conversion_id"]
            isOneToOne: false
            referencedRelation: "planner_conversions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ytd_catchup_entries: {
        Row: {
          business_expenses: number
          company_id: string | null
          company_name: string
          created_at: string
          dental_vision: number
          federal_withholding: number
          gross_income: number
          healthcare_premiums: number
          hsa_contribution: number
          id: string
          medicare_withholding: number
          notes: string
          organization_id: string | null
          other_pretax: number
          owner_person: string
          period_end: string
          period_start: string
          post_tax_deductions: number
          retirement_401k: number
          source_type: string
          ss_withholding: number
          state_withholding: number
          tax_year: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          business_expenses?: number
          company_id?: string | null
          company_name?: string
          created_at?: string
          dental_vision?: number
          federal_withholding?: number
          gross_income?: number
          healthcare_premiums?: number
          hsa_contribution?: number
          id?: string
          medicare_withholding?: number
          notes?: string
          organization_id?: string | null
          other_pretax?: number
          owner_person?: string
          period_end?: string
          period_start?: string
          post_tax_deductions?: number
          retirement_401k?: number
          source_type?: string
          ss_withholding?: number
          state_withholding?: number
          tax_year?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          business_expenses?: number
          company_id?: string | null
          company_name?: string
          created_at?: string
          dental_vision?: number
          federal_withholding?: number
          gross_income?: number
          healthcare_premiums?: number
          hsa_contribution?: number
          id?: string
          medicare_withholding?: number
          notes?: string
          organization_id?: string | null
          other_pretax?: number
          owner_person?: string
          period_end?: string
          period_start?: string
          post_tax_deductions?: number
          retirement_401k?: number
          source_type?: string
          ss_withholding?: number
          state_withholding?: number
          tax_year?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      plaid_items_safe: {
        Row: {
          created_at: string | null
          cursor: string | null
          id: string | null
          institution_id: string | null
          institution_name: string | null
          item_id: string | null
          last_successful_sync_at: string | null
          last_sync_attempt_at: string | null
          last_sync_error: string | null
          last_synced_at: string | null
          organization_id: string | null
          status: string | null
          sync_status: string | null
          updated_at: string | null
          user_id: string | null
          webhook_url: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          cursor?: string | null
          id?: string | null
          institution_id?: string | null
          institution_name?: string | null
          item_id?: string | null
          last_successful_sync_at?: string | null
          last_sync_attempt_at?: string | null
          last_sync_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          status?: string | null
          sync_status?: string | null
          updated_at?: string | null
          user_id?: string | null
          webhook_url?: string | null
        }
        Update: {
          created_at?: string | null
          cursor?: string | null
          id?: string | null
          institution_id?: string | null
          institution_name?: string | null
          item_id?: string | null
          last_successful_sync_at?: string | null
          last_sync_attempt_at?: string | null
          last_sync_error?: string | null
          last_synced_at?: string | null
          organization_id?: string | null
          status?: string | null
          sync_status?: string | null
          updated_at?: string | null
          user_id?: string | null
          webhook_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "plaid_items_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      activate_annual_financial_setup: {
        Args: {
          _activation_key: string
          _baseline: Json
          _expected_revision: number
          _next_draft: Json
          _plan: Json
          _setup_id: string
        }
        Returns: Json
      }
      admin_list_users: {
        Args: Record<PropertyKey, never>
        Returns: {
          account_role: string
          created_at: string
          display_name: string
          email: string
          last_sign_in_at: string
          user_id: string
        }[]
      }
      admin_set_account_role: {
        Args: { _role: string; _user_id: string }
        Returns: string
      }
      allocate_deposit_atomic: {
        Args: { _allocations: Json; _deposit_entry_id: string }
        Returns: Json
      }
      annual_setup_overlapping_schedule: {
        Args: { _stream_id: string; _uid: string }
        Returns: string
      }
      annual_setup_owns_row: {
        Args: { _row_org: string; _row_user: string; _uid: string }
        Returns: boolean
      }
      auto_link_expense_pair: {
        Args: {
          _confidence?: number
          _manual_tx_id: string
          _plaid_tx_id: string
        }
        Returns: Json
      }
      auto_link_expenses_for_user: {
        Args: { _user_id?: string }
        Returns: Json
      }
      can_access_company: { Args: { _company_id: string }; Returns: boolean }
      cleanup_conflicting_transaction_links: {
        Args: { _user_id?: string }
        Returns: Json
      }
      close_company: {
        Args: { _closed_on: string; _company_id: string }
        Returns: string
      }
      get_feature_access_overrides: {
        Args: Record<PropertyKey, never>
        Returns: {
          access_level: string
          feature_key: string
        }[]
      }
      get_my_account_role: { Args: Record<PropertyKey, never>; Returns: string }
      get_plaid_access_token: { Args: { _item_id: string }; Returns: string }
      get_user_org_ids: { Args: { _user_id: string }; Returns: string[] }
      has_feature_access: {
        Args: { _feature_key: string; _user_id: string }
        Returns: boolean
      }
      has_org_role: {
        Args: {
          _org_id: string
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      install_plaid_sync_cron_job: {
        Args: { _secret: string }
        Returns: undefined
      }
      install_planner_cron_job: {
        Args: { _secret: string }
        Returns: undefined
      }
      is_account_level_role: {
        Args: { _role: Database["public"]["Enums"]["app_role"] }
        Returns: boolean
      }
      is_org_admin_or_owner: {
        Args: { _org_id: string; _user_id: string }
        Returns: boolean
      }
      link_group_is_active: { Args: { _group_id: string }; Returns: boolean }
      link_record_owned: {
        Args: {
          _link_org: string
          _link_user: string
          _row_org: string
          _row_user: string
        }
        Returns: boolean
      }
      raw_plaid_identity: { Args: { _linked_id: string }; Returns: string }
      reopen_company: {
        Args: { _company_id: string; _reopened_on: string }
        Returns: string
      }
      repair_stale_link_group: { Args: { _group_id: string }; Returns: boolean }
      repair_stale_links_for_transactions: {
        Args: { _tx_ids: string[] }
        Returns: Json
      }
      select_my_plan: { Args: { _plan: string }; Returns: string }
      store_plaid_token_in_vault: {
        Args: { _item_id: string; _token: string }
        Returns: undefined
      }
      sync_income_hsa_atomic: {
        Args: {
          p_company_id?: string
          p_contribution_date?: string
          p_employee_amount: number
          p_employer_amount: number
          p_income_entry_id: string
          p_notes?: string
        }
        Returns: Json
      }
    }
    Enums: {
      app_role:
        | "owner"
        | "admin"
        | "member"
        | "user"
        | "super_admin"
        | "free"
        | "premium"
        | "premium_beta"
        | "developer"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: [
        "owner",
        "admin",
        "member",
        "user",
        "super_admin",
        "free",
        "premium",
        "premium_beta",
        "developer",
      ],
    },
  },
} as const
