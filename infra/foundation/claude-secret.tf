# The Claude API key Suggest and Review call with (ADR 0012), held exactly as the Finnhub key is
# (finnhub-secret.tf says why at length): in the persistent stack, so it survives the app stack's
# teardown; found by the app stack **by name**; injected into the task as `Claude__ApiKey`, which
# the API binds as `Claude:ApiKey`.
#
# ⚠️ Terraform creates the secret and never learns its value. It writes a placeholder once, as the
# secret is created, and the operator overwrites that by hand after the first apply
# (infra/README.md has the command). The key is in no variable, no `.tfvars` and no state file.
#
# The placeholder matters more here than for Finnhub. The API treats any key as configured, so a
# task started on the placeholder offers Suggest and Review and fails every request at Anthropic.
# `scripts/verify-foundation.sh` fails while the secret still holds it.

locals {
  # Fixed, because being fixed is the coupling between the two stacks and the verify script.
  claude_secret_name        = "compass/claude-api-key"
  claude_secret_placeholder = "placeholder-set-by-hand-after-apply"
}

resource "aws_secretsmanager_secret" "claude_api_key" {
  name        = local.claude_secret_name
  description = "The Claude API key Suggest and Review call with. Value set by hand; Terraform holds a placeholder."

  # No recovery window, for the Finnhub key's reason: the name is what the app stack looks up. The
  # value is not lost with it — a new key can be minted in the Anthropic console.
  recovery_window_in_days = 0
}

# Written once per secret by a create-time provisioner, never by a version resource: finnhub-secret.tf
# says how a version resource would put the placeholder back over a live key on a later apply.
resource "terraform_data" "claude_api_key_placeholder" {
  triggers_replace = aws_secretsmanager_secret.claude_api_key.id

  provisioner "local-exec" {
    command = "aws secretsmanager put-secret-value --region \"$REGION\" --secret-id \"$SECRET_ID\" --secret-string \"$PLACEHOLDER\" --query VersionId --output text"

    environment = {
      REGION      = var.region
      SECRET_ID   = aws_secretsmanager_secret.claude_api_key.id
      PLACEHOLDER = local.claude_secret_placeholder
    }
  }
}
