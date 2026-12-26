data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  state_arn  = "arn:aws:s3:::${var.state_bucket}/${var.state_key}"

  # Whatever the project creates is named with this prefix, so the permissions can be limited to it.
  role_arn_pattern    = "arn:aws:iam::${local.account_id}:role/${var.project_name}-*"
  profile_arn_pattern = "arn:aws:iam::${local.account_id}:instance-profile/${var.project_name}-*"
  provider_host       = "token.actions.githubusercontent.com"
  parameter_arn       = "arn:aws:ssm:${var.aws_region}:${local.account_id}:parameter/${var.project_name}/*"
}

# --- Trust: who can be the role --------------------------------------------------------------

# GitHub signs a short-lived token for every run of a workflow. Registering GitHub as an identity
# provider lets AWS verify those tokens, so the workflows need no access keys: nothing to store
# in GitHub, nothing to leak, nothing to rotate.
resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.provider_host}"
  client_id_list = ["sts.amazonaws.com"]
}

# Only a workflow of this repository, running on this branch, can assume the role. A pull request
# or any other branch carries a different `sub` in its token and is refused.
#
# The repository uses immutable claims, so the `sub` is built from the numeric identifiers of the
# owner and of the repository (repo:owner@id/name@id:ref:refs/heads/main) and not from their
# names. A name can be released and registered by somebody else after a rename or a transfer;
# an identifier never is.
data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.provider_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.provider_host}:sub"
      values   = ["${var.github_subject_prefix}:ref:refs/heads/${var.github_branch}"]
    }
  }
}

resource "aws_iam_role" "github_actions" {
  name                 = "${var.project_name}-github-actions"
  description          = "Assumed by the CD workflow: audits the infrastructure and deploys the images"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = 3600
}

# --- Permissions: what the role can do -------------------------------------------------------

# The role cannot create, change or delete anything in the infrastructure. It reads it, to
# compare it with the code (`terraform plan`), and it runs one command on the instance.
data "aws_iam_policy_document" "permissions" {
  # Terraform reads the state from the bucket and takes a lock while it plans. The lock is a
  # small object next to the state; it is the only thing the role can write.
  statement {
    sid       = "StateBucket"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.state_bucket}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = [var.state_key, "${var.state_key}.tflock"]
    }
  }

  statement {
    sid       = "StateRead"
    actions   = ["s3:GetObject"]
    resources = [local.state_arn, "${local.state_arn}.tflock"]
  }

  statement {
    sid       = "StateLock"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.state_arn}.tflock"]
  }

  # Reading the real state of the network, the disk and the instance. The Describe calls of EC2
  # do not accept a resource: they are the same read-only calls that the console makes.
  statement {
    sid       = "ReadEc2"
    actions   = ["ec2:Describe*"]
    resources = ["*"]
  }

  # Reading the roles, the instance profile and the identity provider that Terraform manages.
  statement {
    sid = "ReadIam"
    actions = [
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListRoleTags",
      "iam:ListInstanceProfilesForRole",
      "iam:GetInstanceProfile",
      "iam:ListInstanceProfileTags",
    ]
    resources = [local.role_arn_pattern, local.profile_arn_pattern]
  }

  statement {
    sid       = "ReadIdentityProvider"
    actions   = ["iam:GetOpenIDConnectProvider", "iam:ListOpenIDConnectProviderTags"]
    resources = [aws_iam_openid_connect_provider.github.arn]
  }

  # The password parameter, and the public parameter that tells the latest image of the system.
  statement {
    sid       = "ReadParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = [local.parameter_arn, "arn:aws:ssm:${var.aws_region}::parameter/aws/service/ami-amazon-linux-latest/*"]
  }

  # The group where the containers write their logs. Listing the groups does not accept a resource
  # (it is the same call the console makes); the tags are read only for the groups of the project.
  statement {
    sid       = "ReadLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid       = "ReadLogGroupTags"
    actions   = ["logs:ListTagsForResource", "logs:ListTagsLogGroup"]
    resources = ["arn:aws:logs:${var.aws_region}:${local.account_id}:log-group:/${var.project_name}/*"]
  }

  statement {
    sid       = "DescribeParameters"
    actions   = ["ssm:DescribeParameters", "ssm:ListTagsForResource"]
    resources = ["*"]
  }

  # Reading a SecureString decrypts it with the key of Parameter Store, and only through it.
  statement {
    sid       = "DecryptParameters"
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  # The deployment: one command, on the instance of the project, with the standard document that
  # runs a shell script. The role cannot run it on any other instance.
  statement {
    sid       = "SendCommandDocument"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript"]
  }

  statement {
    sid       = "SendCommandInstance"
    actions   = ["ssm:SendCommand"]
    resources = ["arn:aws:ec2:${var.aws_region}:${local.account_id}:instance/*"]

    condition {
      test     = "StringEquals"
      variable = "ssm:resourceTag/Project"
      values   = [var.project_name]
    }
  }

  statement {
    sid       = "ReadCommandResult"
    actions   = ["ssm:GetCommandInvocation", "ssm:ListCommandInvocations"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "github_actions" {
  name   = "audit-and-deploy"
  role   = aws_iam_role.github_actions.id
  policy = data.aws_iam_policy_document.permissions.json
}
