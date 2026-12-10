output "role_arn" {
  description = "Role that the CD workflow assumes. It goes in the AWS_ROLE_ARN secret of the repository."
  value       = aws_iam_role.github_actions.arn
}
